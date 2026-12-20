/** Compra de TBC (server/stripe) contra un Stripe falso, el LoginServer falso y un PostgreSQL desechable. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { createApp } from "../server/app.ts";
import { loadConfig, parseStripe } from "../server/config.ts";
import { MAX_EUROS, MIN_EUROS, PACKS, quote, TBC_PER_EURO } from "../server/stripe/packs.ts";
import { validSignature } from "../server/stripe/client.ts";
import { runMigrations } from "../scripts/migrate.ts";
import { startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { sign, startFakeStripe, type FakeStripe } from "./helpers/fake-stripe.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

const ORIGIN = "http://localhost:3000";
const KEY = "sk_test_falsa";
const SECRET = "whsec_falso";
const USER = USERS.ok.id;

let fake: FakeLogin;
let stripe: FakeStripe;
let pg: TestPostgres | null = null;
let sql: SQL;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
    fake = startFakeLogin();
    stripe = startFakeStripe(KEY);
    pg = await startPostgres();
    if (!pg) {
        console.warn("AVISO: sin PostgreSQL de pruebas; se saltan las pruebas de Stripe.");
        return;
    }
    await runMigrations(pg.url);
    sql = new SQL({ url: pg.url, max: 1 });
    app = createApp({
        ...loadConfig({}),
        siteUrl: ORIGIN,
        loginUrl: fake.url,
        databaseUrl: pg.url,
        admins: new Set([USER]),
        stripe: { secretKey: KEY, webhookSecret: SECRET, apiUrl: stripe.url },
    });
}, 60_000);

afterAll(async () => {
    await app?.close();
    await sql?.close();
    await pg?.stop();
    fake.stop();
    stripe.stop();
}, 30_000);

beforeEach(async () => {
    // Cada prueba parte de un saldo conocido: se descuenta lo que quede de la anterior.
    if (!pg) return;
    await sql`insert into users (discord_id) values (${USER}) on conflict do nothing`;
    await sql`update users set tbc = 0 where discord_id = ${USER}`;
});

const skip = () => !pg;
const session = (kind = "ok") => ({ cookie: `session=${tokenFor(kind)}` });

function checkout(body: unknown, headers: Record<string, string> = { ...session(), origin: ORIGIN }) {
    return app.fetch(
        new Request(`${ORIGIN}/api/stripe/checkout`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    );
}
const status = (id: string, kind = "ok") => app.fetch(new Request(`${ORIGIN}/api/stripe/purchases/${id}`, { headers: session(kind) }));

function webhook(type: string, object: unknown, signature?: string) {
    const body = JSON.stringify({ id: "evt_1", type, data: { object } });
    return app.fetch(
        new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST", headers: { "stripe-signature": signature ?? sign(body, SECRET) }, body }),
    );
}
const balance = async () => Number((await sql`select tbc from users where discord_id = ${USER}`)[0].tbc);

/** Crea y paga una sesión; devuelve la sesión pagada, todavía sin abonar. */
async function paid(body: unknown) {
    const { url } = await (await checkout(body)).json();
    return stripe.pay(url.split("/").pop());
}

describe("precios", () => {
    test("los packs salen más baratos que la cantidad libre, y cada uno más que el anterior", () => {
        let last = TBC_PER_EURO;
        for (const p of PACKS) {
            expect(p.tbc / p.euros).toBeGreaterThan(last);
            last = p.tbc / p.euros;
        }
    });

    test("solo se aceptan packs que existen o euros enteros dentro de los límites", () => {
        expect(quote({ pack: "10" })).toEqual({ cents: 1000, tbc: 1075 });
        expect(quote({ euros: 7 })).toEqual({ cents: 700, tbc: 700 });
        for (const bad of [null, {}, { pack: "3" }, { pack: 10 }, { euros: MIN_EUROS - 1 }, { euros: MAX_EUROS + 1 }, { euros: 2.5 }, { euros: "7" }, { euros: NaN }, { pack: "5", euros: 2 }]) {
            expect(quote(bad)).toBeNull();
        }
    });
});

describe("configuración", () => {
    test("la clave de prueba solo vale en http y la real solo en https con la firma puesta", () => {
        const env = (STRIPE_SECRET_KEY: string, STRIPE_WEBHOOK_SECRET?: string) => ({ STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET });
        expect(parseStripe(env("sk_test_x"), ORIGIN)).toBeDefined();
        expect(parseStripe(env("sk_live_x", SECRET), ORIGIN)).toBeUndefined();
        expect(parseStripe(env("sk_test_x", SECRET), "https://theindiebrand.es")).toBeUndefined();
        expect(parseStripe(env("sk_live_x"), "https://theindiebrand.es")).toBeUndefined();
        expect(parseStripe(env("sk_live_x", SECRET), "https://theindiebrand.es")).toBeDefined();
        expect(parseStripe({}, ORIGIN)).toBeUndefined();
    });

    test("sin Stripe configurado las rutas no existen", async () => {
        const off = createApp({ ...loadConfig({}), loginUrl: fake.url, databaseUrl: undefined });
        expect((await off.fetch(new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST" }))).status).toBe(404);
    });

    test("firma: cuerpo cambiado, otro secreto, caducada o ausente no valen", () => {
        const now = Date.now();
        const t = Math.floor(now / 1000);
        expect(validSignature("{}", sign("{}", SECRET, t), SECRET, now)).toBe(true);
        expect(validSignature("{}", `t=${t},v1=${"0".repeat(64)},${sign("{}", SECRET, t).split(",")[1]}`, SECRET, now)).toBe(true);
        expect(validSignature("{ }", sign("{}", SECRET, t), SECRET, now)).toBe(false);
        expect(validSignature("{}", sign("{}", "whsec_otro", t), SECRET, now)).toBe(false);
        expect(validSignature("{}", sign("{}", SECRET, t - 301), SECRET, now)).toBe(false);
        for (const h of [null, "", "t=,v1=", `t=${t}`, `t=${t},v1=zz`]) expect(validSignature("{}", h, SECRET, now)).toBe(false);
    });
});

describe("pagar", () => {
    test("sin sesión 401, desde otra web 403, cantidad no válida 400", async () => {
        if (skip()) return;
        const before = stripe.created.length;
        expect((await checkout({ pack: "5" }, { origin: ORIGIN })).status).toBe(401);
        expect((await checkout({ pack: "5" }, { ...session(), origin: "https://evil.example" })).status).toBe(403);
        expect((await checkout({ pack: "5" }, session())).status).toBe(403);
        expect((await checkout({ euros: 1 })).status).toBe(400);
        expect(stripe.created.length).toBe(before);
    });

    test("el precio lo pone el servidor, digan lo que digan los demás campos", async () => {
        if (skip()) return;
        const r = await checkout({ pack: "20", cents: 1, tbc: 999999, discord_id: USERS.ok2.id });
        expect(r.status).toBe(200);
        const p = stripe.created.at(-1)!;
        expect(p.get("line_items[0][price_data][unit_amount]")).toBe("2000");
        for (const prefix of ["metadata", "payment_intent_data[metadata]"]) {
            expect(p.get(`${prefix}[tbc]`)).toBe("2200");
            expect(p.get(`${prefix}[discord_id]`)).toBe(USER);
        }
    });

    test("se abona una sola vez aunque lleguen a la vez varios avisos y la vuelta del usuario", async () => {
        if (skip()) return;
        const s = await paid({ pack: "5" });
        const rs = await Promise.all([webhook("checkout.session.completed", s), status(s.id), webhook("checkout.session.completed", s), status(s.id)]);
        expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
        expect(await balance()).toBe(525);
        const rows = await sql`select reason, actor from tbc_transactions where reference = ${`stripe:${s.id}`}`;
        expect(rows.length).toBe(1);
        expect([rows[0].reason, rows[0].actor]).toEqual(["compra de TBC", "stripe"]);
        const me = await (await app.fetch(new Request(`${ORIGIN}/api/tbc/me`, { headers: session() }))).json();
        expect([me.canBuy, me.movements[0].by]).toEqual([true, "stripe"]);
    });

    test("muchas confirmaciones a la vez de la misma compra: ninguna falla y se abona una vez", async () => {
        if (skip()) return;
        for (let i = 0; i < 25; i++) {
            const before = await balance();
            const s = await paid({ pack: "5" });
            const rs = await Promise.all(Array.from({ length: 8 }, (_, j) => (j % 2 ? status(s.id) : webhook("checkout.session.completed", s))));
            expect(rs.map((r) => r.status)).toEqual(Array(8).fill(200));
            expect(await balance()).toBe(before + 525);
        }
    });

    test("sin pagar no se abona; una compra ajena no se puede consultar", async () => {
        if (skip()) return;
        const { url } = await (await checkout({ euros: 3 })).json();
        const id = url.split("/").pop();
        expect(await (await status(id)).json()).toEqual({ done: false, tbc: 300 });
        expect((await webhook("checkout.session.completed", stripe.sessions.get(id))).status).toBe(200);
        expect(await balance()).toBe(0);
        expect((await status(id, "ok2")).status).toBe(404);
        expect((await status("cs_test_noexiste")).status).toBe(404);
    });

    test("avisos con firma falsa, de otros proyectos o con un importe que no cuadra no abonan", async () => {
        if (skip()) return;
        const s = await paid({ pack: "5" });
        expect((await webhook("checkout.session.completed", s, "t=1,v1=00")).status).toBe(400);
        expect((await webhook("checkout.session.completed", { ...s, metadata: { ...s.metadata, app: "nagatoro" } })).status).toBe(200);
        expect((await webhook("checkout.session.completed", { ...s, amount_total: 1 })).status).toBe(503);
        expect((await webhook("invoice.paid", {})).status).toBe(200);
        expect(await balance()).toBe(0);
    });
});

describe("devoluciones y reclamaciones", () => {
    const bought = async (body: unknown) => {
        const s = await paid(body);
        await webhook("checkout.session.completed", s);
        return s.payment_intent as string;
    };
    const row = async (pi: string) => {
        const [r] = await sql`select to_recover, recovered from purchases where payment_intent = ${pi}`;
        return [Number(r.to_recover), Number(r.recovered)];
    };

    test("parcial y luego total: retira solo la diferencia, y repetir el aviso no cambia nada", async () => {
        if (skip()) return;
        const pi = await bought({ pack: "10" });
        stripe.payments.get(pi).latest_charge.amount_refunded = 400;
        expect((await webhook("charge.refunded", { payment_intent: pi })).status).toBe(200);
        expect(await balance()).toBe(1075 - 430);
        stripe.payments.get(pi).latest_charge.amount_refunded = 1000;
        await webhook("charge.refunded", { payment_intent: pi });
        await webhook("charge.refunded", { payment_intent: pi });
        expect(await balance()).toBe(0);
        expect(await row(pi)).toEqual([1075, 1075]);
    });

    test("si ya se los gastó, retira lo que queda y el resto sale en el panel", async () => {
        if (skip()) return;
        const pi = await bought({ pack: "5" });
        await sql`update users set tbc = 100 where discord_id = ${USER}`;
        stripe.payments.get(pi).latest_charge.amount_refunded = 500;
        await webhook("charge.refunded", { payment_intent: pi });
        expect(await balance()).toBe(0);
        expect(await row(pi)).toEqual([525, 100]);
    });

    test("una reclamación retira los TBC y, si se gana, los devuelve", async () => {
        if (skip()) return;
        const pi = await bought({ pack: "20" });
        const d = { payment_intent: pi, status: "needs_response" };
        stripe.disputes.push(d);
        await webhook("charge.dispute.created", d);
        expect(await balance()).toBe(0);
        d.status = "won";
        await webhook("charge.dispute.closed", d);
        expect(await balance()).toBe(2200);
    });

    test("si la devolución llega antes que el pago, pide que se reintente; las de otros proyectos se ignoran", async () => {
        if (skip()) return;
        const s = await paid({ pack: "5" });
        stripe.payments.get(s.payment_intent).latest_charge.amount_refunded = 500;
        expect((await webhook("charge.refunded", { payment_intent: s.payment_intent })).status).toBe(503);
        stripe.payments.set("pi_nagatoro", { metadata: {}, latest_charge: { amount: 100, amount_refunded: 100 } });
        expect((await webhook("charge.refunded", { payment_intent: "pi_nagatoro" })).status).toBe(200);
    });
});
