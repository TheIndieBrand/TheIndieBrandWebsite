// `reference` is required to move balance, repeating a request with the same one doesn't charge twice
// it's stored as `svc:<service>:<reference>` so two services never collide
import type { createAuth } from "../auth.ts";
import { TbcError, type Db } from "../db/index.ts";
import { cleanCode } from "../db/discounts.ts";
import { GIFT_CODE, giftState, type GiftRow } from "../db/gifts.ts";
import { accessUntil, hasAccess, nextPrice, type PlanRow, type SubscriptionRow } from "../db/subscriptions.ts";
import { hasContentType, privateJson as json, SNOWFLAKE } from "../http.ts";
import { bearerKey, hashKey } from "./keys.ts";
import { badgeUrl } from "./badges.ts";
import { levelOf } from "./levels.ts";
import { logoUrl } from "./logos.ts";
import type { Store, TxRow } from "./store.ts";

const REFERENCE = /^[A-Za-z0-9._:-]{1,80}$/;
const PLAN_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const MAX_BODY = 8 * 1024;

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

function publicSubscription(s: SubscriptionRow, siteUrl: string) {
    return {
        id: s.id,
        plan: s.planId,
        name: s.planName,
        service: s.serviceName,
        logo: logoUrl(siteUrl, s.planId, s.logoHash),
        price: s.price,
        nextPrice: nextPrice(s),
        gift: s.gift,
        status: s.status,
        cancelled: s.cancelledAt !== null,
        periodEnd: s.periodEnd?.toISOString() ?? null,
        until: accessUntil(s, new Date())?.toISOString() ?? null,
    };
}

function publicGift(g: GiftRow, siteUrl: string) {
    return { plan: g.planName, service: g.serviceName, logo: logoUrl(siteUrl, g.planId, g.logoHash), months: g.months, until: g.until?.toISOString() ?? null };
}

type Movement = { amount: number; reason: string; reference: string; xp: boolean };

async function readMovement(req: Request): Promise<Movement | string> {
    if (!hasContentType(req, "application/json")) return "Content-Type debe ser application/json";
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
    const { amount, reason, reference, xp } = body as Record<string, unknown>;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) return "amount debe ser un entero mayor que 0";
    if (typeof reason !== "string" || reason.trim().length < 1 || reason.trim().length > 64) return "reason debe tener entre 1 y 64 caracteres";
    if (typeof reference !== "string" || !REFERENCE.test(reference)) return "reference debe tener entre 1 y 80 caracteres (letras, números y . _ : -)";
    if (xp !== undefined && typeof xp !== "boolean") return "xp debe ser true o false";
    return { amount, reason: reason.trim(), reference, xp: xp !== false };
}

export function createTbcApi(deps: { db: Db; store: Store; auth: ReturnType<typeof createAuth>; canBuy: boolean; siteUrl: string }) {
    const { db, store, auth, canBuy, siteUrl } = deps;
    const subs = db.subscriptions;

    // `image` is a png so bots can show it in discord
    function publicLevel(xp: number) {
        const l = levelOf(xp);
        return {
            xp,
            level: l.level,
            name: l.name,
            badge: { id: l.badge.id, name: l.badge.name, image: badgeUrl(siteUrl, l.badge.id) },
            levelXp: l.levelXp,
            nextXp: l.nextXp,
        };
    }

    async function me(req: Request): Promise<Response> {
        const identity = await auth.requireIdentity(req);
        if (identity instanceof Response) return identity;
        const balance = (await store.balance(identity.id)) ?? 0;
        const movements = await store.transactions({ discordId: identity.id, limit: 50 });
        const subscriptions = await subs.ofUser(identity.id);
        const xp = await db.community.xp(identity.id);
        return json(200, {
            balance,
            canBuy,
            level: publicLevel(xp),
            movements: movements.map(publicTx),
            subscriptions: subscriptions.map((s) => publicSubscription(s, siteUrl)),
        });
    }

    // only with a session, so codes can't be guessed anonymously
    async function discount(req: Request, code: string): Promise<Response> {
        const who = await auth.requireIdentity(req);
        if (who instanceof Response) return who;
        const planId = new URL(req.url).searchParams.get("plan");
        try {
            const { discount: d } = await db.discounts.check(cleanCode(code), who.id, planId === null ? "tbc" : { plan: planId });
            return json(200, { code: d.code, percent: d.percent, months: d.months });
        } catch (e) {
            if (!(e instanceof TbcError)) throw e;
            return json(404, { error: e.message, code: e.code });
        }
    }

    // looking never opens it: discord and other apps visit the link to preview it
    async function gift(req: Request, code: string): Promise<Response> {
        const isRead = req.method === "GET" || req.method === "HEAD";
        if (!isRead && req.method !== "POST") return json(405, { error: "método no permitido" }, { Allow: "GET, POST" });
        if (!isRead && req.headers.get("origin") !== siteUrl) return json(403, { error: "origen no permitido" });
        if (!GIFT_CODE.test(code)) return json(404, { error: "No encontrado" });
        const who = await auth.requireIdentity(req);
        if (who instanceof Response && (!isRead || who.status !== 401)) return who;
        const me = who instanceof Response ? null : who.id;

        if (!isRead) {
            try {
                return json(200, { status: "mine", gift: publicGift(await db.gifts.claim(code, me!), siteUrl) });
            } catch (e) {
                if (!(e instanceof TbcError)) throw e;
                return json(e.code === "unavailable" ? 404 : 409, { error: e.message, code: e.code });
            }
        }
        const g = await db.gifts.get(code);
        if (!g) return json(404, { error: "No encontrado" });
        const state = giftState(g, new Date());
        if (state === "claimed" && g.claimedBy === me) return json(200, { status: "mine", gift: publicGift(g, siteUrl) });
        if (state === "claimed") return json(200, { status: "claimed", login: !me });
        if (state !== "open") return json(200, { status: "gone" });
        if (!me) return json(200, { status: "login", personal: g.recipient !== null });
        if (g.recipient && g.recipient !== me) return json(200, { status: "other" });
        const s = await subs.ofService(me, g.serviceId);
        // they pay for it now: say what happens before opening
        return json(200, { status: "open", replaces: s && !s.gift && s.planId === g.planId ? s.planName : null });
    }

    const publicPlan = (p: PlanRow) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        price: p.price,
        service: p.serviceName,
        logo: logoUrl(siteUrl, p.id, p.logoHash),
    });

    async function plans(): Promise<Response> {
        const all = await subs.allPlans();
        return json(200, { plans: all.filter((p) => !p.retired && !p.serviceDisabled).map(publicPlan) }, { "Cache-Control": "public, max-age=60" });
    }

    // also of a retired plan: whoever has it still sees it
    async function planLogo(req: Request, id: string): Promise<Response> {
        const logo = PLAN_ID.test(id) ? await subs.planLogo(id) : null;
        if (!logo) return json(404, { error: "No encontrado" });
        const exact = new URL(req.url).searchParams.get("v") === logo.hash;
        return new Response(Buffer.from(logo.data, "base64"), {
            headers: { "Content-Type": logo.type, "Cache-Control": exact ? "public, max-age=31536000, immutable" : "public, max-age=300" },
        });
    }

    async function plan(id: string): Promise<Response> {
        const p = PLAN_ID.test(id) ? await subs.plan(id) : null;
        if (!p || p.retired || p.serviceDisabled) return json(404, { error: "No encontrado" });
        return json(200, publicPlan(p));
    }

    // the user's own clicks: subscribe, cancel and resume
    async function mySubscriptions(req: Request, id: string | undefined, action: string | undefined): Promise<Response> {
        if (req.method !== "POST") return json(405, { error: "método no permitido" }, { Allow: "POST" });
        if (req.headers.get("origin") !== siteUrl) return json(403, { error: "origen no permitido" });
        if (!hasContentType(req, "application/json")) return json(400, { error: "se esperaba JSON" });
        const who = await auth.requireIdentity(req);
        if (who instanceof Response) return who;
        try {
            if (id) {
                const done = action === "cancel" ? await subs.cancel(who.id, Number(id)) : await subs.resume(who.id, Number(id));
                return done ? json(200, { ok: true }) : json(404, { error: "No encontrado" });
            }
            const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
            if (typeof body?.plan !== "string" || !PLAN_ID.test(body.plan) || !Number.isSafeInteger(body.price)) {
                return json(400, { error: "plan no válido" });
            }
            const code = cleanCode(body.code);
            await subs.subscribe(who.id, body.plan, body.price as number, new Date(), code || null);
            return json(200, { ok: true });
        } catch (e) {
            if (!(e instanceof TbcError)) throw e;
            const status = e.code === "insufficient" ? 402 : e.code === "unavailable" ? 404 : 409;
            return json(status, { error: e.message, code: e.code });
        }
    }

    async function service(req: Request, pathname: string): Promise<Response> {
        const m = /^\/api\/tbc\/users\/([^/]+)(?:\/(charge|credit|subscription|level|xp))?$/.exec(pathname);
        if (!m) return json(404, { error: "No encontrado" });
        const [, userId, action] = m as unknown as [string, string, "charge" | "credit" | "subscription" | "level" | "xp" | undefined];

        // check the key before anything else, to give no hints without it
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

        // no permission needed, a service only sees its own subscriptions
        if (action === "subscription") {
            if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
            const s = await subs.ofService(userId, svc.id);
            const now = new Date();
            const until = s && accessUntil(s, now);
            return json(200, {
                id: userId,
                active: !!s && hasAccess(s, now),
                plan: s?.planId ?? null,
                status: s?.status ?? null,
                until: until?.toISOString() ?? null,
                cancelled: !!s?.cancelledAt,
                gift: !!s?.gift,
            });
        }

        if (action === "level") {
            if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
            if (!svc.canRead && !svc.canXp) return json(403, { error: "este servicio no puede leer niveles" });
            return json(200, { id: userId, ...publicLevel(await db.community.xp(userId)) });
        }

        if (req.method !== "POST") return json(405, { error: "método no permitido" }, { Allow: "POST" });
        if (action === "charge" && !svc.canCharge) return json(403, { error: "este servicio no puede cobrar" });
        if (action === "credit" && !svc.canCredit) return json(403, { error: "este servicio no puede abonar" });
        if (action === "xp" && !svc.canXp) return json(403, { error: "este servicio no puede sumar XP" });

        const mv = await readMovement(req);
        if (typeof mv === "string") return json(400, { error: mv });
        if (action === "charge" && svc.maxCharge !== null && mv.amount > svc.maxCharge) {
            return json(422, { error: `supera el máximo por cobro de este servicio (${svc.maxCharge})` });
        }
        if (action === "credit" && mv.amount > svc.maxCredit) {
            return json(422, { error: `supera el máximo por abono de este servicio (${svc.maxCredit})` });
        }

        if (action === "xp" && mv.amount > svc.maxXp) {
            return json(422, { error: `supera el máximo de XP por vez de este servicio (${svc.maxXp})` });
        }

        if (action === "xp") {
            try {
                const r = await db.community.addXp({
                    discordId: userId,
                    delta: mv.amount,
                    reason: mv.reason,
                    reference: `svc:${svc.id}:${mv.reference}`,
                    actor: `svc:${svc.id}`,
                });
                return json(200, { id: userId, ...publicLevel(r.xp), levelUp: levelOf(r.xp).level > levelOf(r.before).level, applied: r.applied });
            } catch (e) {
                if (!(e instanceof TbcError)) throw e;
                return json(e.code === "conflict" ? 409 : 400, { error: e.message });
            }
        }

        const delta = action === "charge" ? -mv.amount : mv.amount;
        try {
            const r = await db.applyTbc(userId, delta, mv.reason, `svc:${svc.id}:${mv.reference}`, {
                actor: `svc:${svc.id}`,
                createUser: action === "credit",
                xp: mv.xp,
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
            const g = /^\/api\/gift\/([^/]+)$/.exec(pathname);
            if (g) return gift(req, g[1]!);
            let m = /^\/api\/tbc\/me\/subscriptions(?:\/([0-9]{1,15})\/(cancel|resume))?$/.exec(pathname);
            if (m) return mySubscriptions(req, m[1], m[2]);
            m = /^\/api\/tbc\/plans(?:\/([^/]+?)(\/logo)?)?$/.exec(pathname);
            if (m) {
                if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
                if (!m[1]) return plans();
                return m[2] ? planLogo(req, m[1]) : plan(m[1]);
            }
            m = /^\/api\/tbc\/discounts\/([^/]+)$/.exec(pathname);
            if (m) {
                if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
                return discount(req, m[1]!);
            }
            return service(req, pathname);
        },
    };
}
