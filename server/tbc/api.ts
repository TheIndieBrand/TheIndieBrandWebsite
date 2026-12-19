/**
 * API de TBC.
 *
 * Para los servicios, con `Authorization: Bearer tibk_…`:
 *   GET  /api/tbc/users/:id          saldo (permiso "leer")
 *   POST /api/tbc/users/:id/charge   cobrar {amount, reason, reference} (permiso "cobrar")
 *   POST /api/tbc/users/:id/credit   abonar {amount, reason, reference} (permiso "abonar", con tope)
 *
 * Para el usuario, con su sesión:
 *   GET  /api/tbc/me                 saldo y últimos movimientos
 *
 * `reference` es obligatoria al mover saldo: repetir una petición con la misma referencia no
 * cobra dos veces. Se guarda como `svc:<servicio>:<referencia>`, así que dos servicios no chocan.
 */
import { BusyError, type createAuth } from "../auth.ts";
import { TbcError, type Db } from "../db/index.ts";
import { bearerKey, hashKey } from "./keys.ts";
import type { Store, TxRow } from "./store.ts";

const SNOWFLAKE = /^[0-9]{17,20}$/;
const REFERENCE = /^[A-Za-z0-9._:-]{1,80}$/;
const MAX_BODY = 8 * 1024;

const HEADERS = {
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
}

/** Cómo se ve quién hizo un movimiento desde fuera: el servicio, "ajuste" (administración), "stripe" (compras) o null. */
export function publicActor(actor: string | null): string | null {
    if (!actor) return null;
    if (actor.startsWith("svc:")) return actor.slice(4);
    if (actor.startsWith("admin:")) return "ajuste";
    if (actor === "stripe") return "stripe";
    return null;
}

function publicTx(t: TxRow) {
    return {
        delta: t.delta,
        balanceAfter: t.balanceAfter,
        reason: t.reason,
        by: publicActor(t.actor),
        createdAt: t.createdAt.toISOString(),
    };
}

type Movement = { amount: number; reason: string; reference: string };

async function readMovement(req: Request): Promise<Movement | string> {
    if (!/^application\/json(;|$)/i.test(req.headers.get("content-type") ?? "")) return "Content-Type debe ser application/json";
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return "cuerpo demasiado grande";
    let body: unknown;
    try {
        const text = await req.text();
        if (text.length > MAX_BODY) return "cuerpo demasiado grande";
        body = JSON.parse(text);
    } catch {
        return "JSON no válido";
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return "se esperaba un objeto JSON";
    const { amount, reason, reference } = body as Record<string, unknown>;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) return "amount debe ser un entero mayor que 0";
    if (typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 64) return "reason debe tener entre 1 y 64 caracteres";
    if (typeof reference !== "string" || !REFERENCE.test(reference)) return "reference debe tener entre 1 y 80 caracteres (letras, números y . _ : -)";
    return { amount, reason: reason.trim(), reference };
}

export function createTbcApi(deps: { db: Db; store: Store; auth: ReturnType<typeof createAuth>; canBuy: boolean }) {
    const { db, store, auth, canBuy } = deps;

    async function me(req: Request): Promise<Response> {
        let identity;
        try {
            identity = await auth.identify(req);
        } catch (e) {
            if (e instanceof BusyError) return json(503, { error: "servicio de inicio de sesión ocupado" }, { "Retry-After": "2" });
            return json(502, { error: "servicio de inicio de sesión no disponible" });
        }
        if (!identity) return json(401, { error: "no autenticado" });
        const balance = (await store.balance(identity.id)) ?? 0;
        const movements = await store.transactions({ discordId: identity.id, limit: 50 });
        return json(200, { balance, canBuy, movements: movements.map(publicTx) });
    }

    async function service(req: Request, pathname: string): Promise<Response> {
        const m = /^\/api\/tbc\/users\/([^/]+)(?:\/(charge|credit))?$/.exec(pathname);
        if (!m) return json(404, { error: "No encontrado" });
        const [, userId, action] = m as unknown as [string, string, "charge" | "credit" | undefined];

        // La clave se comprueba antes que nada más, para no dar pistas sin ella.
        const key = bearerKey(req.headers.get("authorization"));
        const found = key ? await store.findKey(hashKey(key)) : null;
        if (!found) return json(401, { error: "clave no válida" }, { "WWW-Authenticate": 'Bearer realm="tbc"' });
        const svc = found.service;
        if (svc.disabledAt) return json(403, { error: "el servicio está desactivado" });
        await store.touchKey(found.keyId);

        if (!SNOWFLAKE.test(userId)) return json(400, { error: "id de usuario no válido" });

        if (!action) {
            if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
            if (!svc.canRead) return json(403, { error: "este servicio no puede leer saldos" });
            return json(200, { id: userId, balance: (await store.balance(userId)) ?? 0 });
        }

        if (req.method !== "POST") return json(405, { error: "método no permitido" }, { Allow: "POST" });
        if (action === "charge" && !svc.canCharge) return json(403, { error: "este servicio no puede cobrar" });
        if (action === "credit" && !svc.canCredit) return json(403, { error: "este servicio no puede abonar" });

        const mv = await readMovement(req);
        if (typeof mv === "string") return json(400, { error: mv });
        if (action === "charge" && svc.maxCharge !== null && mv.amount > svc.maxCharge) {
            return json(422, { error: `supera el máximo por cobro de este servicio (${svc.maxCharge})` });
        }
        if (action === "credit" && mv.amount > svc.maxCredit) {
            return json(422, { error: `supera el máximo por abono de este servicio (${svc.maxCredit})` });
        }

        const delta = action === "charge" ? -mv.amount : mv.amount;
        try {
            const r = await db.applyTbc(userId, delta, mv.reason, `svc:${svc.id}:${mv.reference}`, {
                actor: `svc:${svc.id}`,
                createUser: action === "credit",
            });
            return json(200, { id: userId, balance: r.balance, applied: r.applied });
        } catch (e) {
            if (!(e instanceof TbcError)) throw e;
            if (e.code === "insufficient" || e.code === "unknown_user") {
                return json(402, { error: "saldo insuficiente", balance: (await store.balance(userId)) ?? 0 });
            }
            if (e.code === "conflict") return json(409, { error: e.message });
            return json(400, { error: e.message });
        }
    }

    return {
        async handle(req: Request, pathname: string): Promise<Response> {
            if (pathname === "/api/tbc/me") {
                if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
                return me(req);
            }
            return service(req, pathname);
        },
    };
}
