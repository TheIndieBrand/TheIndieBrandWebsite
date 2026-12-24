// gifts, discount codes and community levels
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMigrations } from "../scripts/migrate.ts";
import { createApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { newGiftCode } from "../src/server/db/gifts.ts";
import { createDb, type Db } from "../src/server/db/index.ts";
import { ADMIN_SLOT } from "../src/server/tbc/index.ts";
import { hashKey, newKey } from "../src/server/tbc/keys.ts";
import { BADGES, badgeOf, LEVEL_NAMES, levelOf, MAX_LEVEL, xpAt } from "../src/server/tbc/levels.ts";
import { SEASONS, seasonOf } from "../src/server/tbc/seasons.ts";
import { startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { sign, startFakeStripe, type FakeStripe } from "./helpers/fake-stripe.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

const ORIGIN = "http://localhost:3000";
const ME = USERS.ok.id;
const SECRET = "whsec_pruebas";
let fake: FakeLogin;
let stripe: FakeStripe;
let pg: TestPostgres | null = null;
let sql: SQL;
let db: Db;
let app: ReturnType<typeof createApp>;
let key = "";
const dist = mkdtempSync(path.join(tmpdir(), "tib-offers-dist-"));
for (const d of ["admin", "insignias", ...SEASONS.map((s) => `gift/${s}`)]) mkdirSync(path.join(dist, d), { recursive: true });
writeFileSync(path.join(dist, "404.html"), "<!doctype html><title>404</title>");
for (const s of SEASONS) writeFileSync(path.join(dist, "gift", s, "index.html"), `<!doctype html><title>Regalo ${s}</title>`);
writeFileSync(path.join(dist, "insignias", "taza.png"), "png");
writeFileSync(path.join(dist, "insignias", "taza.svg"), "<svg/>");
writeFileSync(path.join(dist, "admin", "index.html"), `<!doctype html><title>Panel</title>${ADMIN_SLOT}`);

const on = (s: string) => new Date(`${s}T12:00:00Z`);
let last = 0;
async function user(tbc = 0): Promise<string> {
    const id = `7${String(++last).padStart(17, "0")}`;
    await db.upsertUser(id);
    if (tbc) await db.applyTbc(id, tbc, "saldo");
    return id;
}
const balance = async (id: string) => Number((await sql`select tbc from users where discord_id = ${id}`)[0].tbc);
const subsOf = (id: string) => db.subscriptions.ofUser(id);
// a plan in its own service, so tests don't share the "one per service" rule
let plans = 0;
async function newPlan(price = 100, service?: string): Promise<{ id: string; service: string }> {
    const n = ++plans;
    if (!service) await sql`insert into services (id, name, created_by) values (${(service = `s${n}`)}, ${service}, 'test')`;
    await db.subscriptions.createPlan({ id: `p${n}`, serviceId: service, name: `Plan ${n}`, description: "", price }, "test");
    return { id: `p${n}`, service };
}
async function newGift(planId: string, g: { recipient?: string; months?: number; lastDay?: string; direct?: boolean } = {}, now?: Date): Promise<string> {
    const code = newGiftCode();
    await db.gifts.create({ code, planId, recipient: g.recipient ?? null, months: g.months ?? null, lastDay: g.lastDay ?? null, direct: g.direct ?? false }, "test", now);
    return code;
}
let codes = 0;
async function newCode(d: { percent?: number; target?: "tbc" | "subscriptions" | "all"; planId?: string; months?: number; maxUses?: number; lastDay?: string } = {}): Promise<string> {
    const code = `CODE-${++codes}`;
    await db.discounts.create(
        { code, percent: d.percent ?? 50, target: d.target ?? "all", planId: d.planId ?? null, months: d.months ?? null, maxUses: d.maxUses ?? null, lastDay: d.lastDay ?? null },
        "test",
    );
    return code;
}

const cookie = (kind: string | null) => (kind === null ? {} : { cookie: `session=${tokenFor(kind)}` });
const post = (p: string, body: unknown, opts: { kind?: string | null; origin?: string } = {}) =>
    app.fetch(
        new Request(`${ORIGIN}${p}`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: opts.origin ?? ORIGIN, ...cookie(opts.kind === undefined ? "ok" : opts.kind) } as Record<string, string>,
            body: JSON.stringify(body),
        }),
    );
const get = (p: string, kind: string | null = "ok") => app.fetch(new Request(`${ORIGIN}${p}`, { headers: cookie(kind) as Record<string, string> }));
const admin = (p: string, form?: Record<string, string>) =>
    app.fetch(
        new Request(`${ORIGIN}${p}`, {
            method: form ? "POST" : "GET",
            headers: { cookie: `session=${tokenFor("ok")}`, origin: ORIGIN, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
            body: form ? new URLSearchParams(form).toString() : undefined,
        }),
    );
const service = (p: string, body?: unknown) =>
    app.fetch(
        new Request(`${ORIGIN}/api/tbc/users/${p}`, {
            method: body ? "POST" : "GET",
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
        }),
    );
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

beforeAll(async () => {
    fake = startFakeLogin();
    stripe = startFakeStripe("sk_test_x");
    pg = await startPostgres();
    if (!pg) throw new Error("hace falta PostgreSQL de pruebas");
    await runMigrations(pg.url);
    sql = new SQL({ url: pg.url, max: 1 });
    db = createDb(pg.url);
    app = createApp({
        ...loadConfig({}),
        distDir: dist,
        siteUrl: ORIGIN,
        loginUrl: fake.url,
        databaseUrl: pg.url,
        admins: new Set([ME]),
        stripe: { secretKey: "sk_test_x", webhookSecret: SECRET, apiUrl: stripe.url },
    });
    await sql`insert into services (id, name, can_charge, max_charge, can_read, can_xp, max_xp, created_by) values ('bot', 'Bot', true, 1000, true, true, 500, 'test')`;
    key = newKey();
    await sql`insert into service_keys (service_id, key_hash, hint, created_by) values ('bot', ${hashKey(key)}, 'x', 'test')`;
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    await sql?.close();
    await pg?.stop();
    fake.stop();
    stripe.stop();
    rmSync(dist, { recursive: true, force: true });
}, 30_000);

describe("regalos", () => {
    test("el del primero que llega: dos a la vez, solo uno se lo queda", async () => {
        const p = await newPlan();
        const code = await newGift(p.id);
        const [a, b] = [await user(), await user()];
        const r = await Promise.allSettled([db.gifts.claim(code, a), db.gifts.claim(code, b)]);
        expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
        expect((await subsOf(a)).length + (await subsOf(b)).length).toBe(1);
    });

    test("el de una persona: otra no puede abrirlo y no se gasta", async () => {
        const p = await newPlan();
        const [a, b] = [await user(), await user()];
        const code = await newGift(p.id, { recipient: a });
        await refused(db.gifts.claim(code, b), "gift");
        await db.gifts.claim(code, a);
        // opening it again gives nothing new
        await db.gifts.claim(code, a);
        expect((await subsOf(a)).length).toBe(1);
    });

    test("para siempre: ni se cobra ni se acaba, y el servicio lo ve activo", async () => {
        const u = await user(500);
        await sql`insert into plans (id, service_id, name, price, created_by) values ('bot-plan', 'bot', 'Bot', 100, 'test')`;
        await db.gifts.claim(await newGift("bot-plan"), u);
        await db.subscriptions.renewDue(on("2040-01-01"));
        expect(await balance(u)).toBe(500);
        expect(await (await service(`${u}/subscription`)).json()).toEqual({
            id: u, active: true, plan: "bot-plan", status: "active", until: null, cancelled: false, gift: true,
        });
    });

    test("por meses: cuenta desde que se abre y acaba sin cobrar", async () => {
        const p = await newPlan();
        const u = await user(500);
        await db.gifts.claim(await newGift(p.id, { months: 3 }), u, on("2027-01-31"));
        const [s] = await subsOf(u);
        expect(s!.periodEnd!.toISOString().slice(0, 10)).toBe("2027-04-30");
        await db.subscriptions.renewDue(on("2027-04-29"));
        expect((await subsOf(u)).length).toBe(1);
        await db.subscriptions.renewDue(on("2027-05-01"));
        expect((await subsOf(u)).length).toBe(0);
        expect(await balance(u)).toBe(500);
    });

    test("hasta un día: ese día cuenta entero en hora de Madrid, y después el enlace no vale", async () => {
        const p = await newPlan();
        const code = await newGift(p.id, { lastDay: "2027-06-30" });
        await refused(db.gifts.claim(code, await user(), new Date("2027-06-30T22:00:00Z")), "unavailable");
        const u = await user();
        await db.gifts.claim(code, u, new Date("2027-06-30T21:59:00Z"));
        expect((await subsOf(u))[0]!.periodEnd!.toISOString()).toBe("2027-06-30T22:00:00.000Z");
    });

    test("quien paga ese plan conserva lo pagado y suma el regalo; con otro plan se rechaza sin gastarlo", async () => {
        const p = await newPlan();
        const other = await newPlan(200, p.service);
        const u = await user(1000);
        await db.subscriptions.subscribe(u, p.id, 100, on("2027-01-10"));
        const wrong = await newGift(other.id);
        await refused(db.gifts.claim(wrong, u, on("2027-01-15")), "other_plan");
        expect((await db.gifts.get(wrong))!.claimedAt).toBeNull();
        await db.gifts.claim(await newGift(p.id, { months: 1 }), u, on("2027-01-15"));
        const [s, more] = await subsOf(u);
        expect(more).toBeUndefined();
        expect([s!.gift, s!.periodEnd!.toISOString().slice(0, 10)]).toEqual([true, "2027-03-10"]);
        await db.subscriptions.renewDue(on("2027-02-11"));
        expect(await balance(u)).toBe(900);
    });

    test("un regalo no se cancela ni se reanuda como una de pago", async () => {
        const p = await newPlan();
        const u = await user(500);
        await db.gifts.claim(await newGift(p.id), u);
        const [s] = await subsOf(u);
        expect(await db.subscriptions.cancel(u, s!.id)).toBe(false);
        expect(await db.subscriptions.resume(u, s!.id)).toBe(false);
    });

    test("anulado no se abre, y uno abierto ya no se anula", async () => {
        const p = await newPlan();
        const code = await newGift(p.id);
        expect(await db.gifts.revoke(code)).toBe(true);
        await refused(db.gifts.claim(code, await user()), "unavailable");
        const used = await newGift(p.id);
        await db.gifts.claim(used, await user());
        expect(await db.gifts.revoke(used)).toBe(false);
    });

    test("en la web: el enlace enseña la página, mirarlo no lo gasta y no dice para quién es", async () => {
        const p = await newPlan();
        const stranger = await user();
        const mine = await newGift(p.id, { months: 2 });
        const page = await get(`/gift/${mine}`, null);
        expect([page.status, page.headers.get("x-robots-tag")]).toEqual([200, "noindex"]);
        expect(await page.text()).toContain(`Regalo ${seasonOf(new Date())}`);
        expect(await (await get(`/api/gift/${mine}`, null)).json()).toEqual({ status: "login", personal: false });
        expect(await (await get(`/api/gift/${mine}`)).json()).toEqual({ status: "open", replaces: null });
        expect((await db.gifts.get(mine))!.claimedAt).toBeNull();
        expect((await post(`/api/gift/${mine}`, {}, { kind: null })).status).toBe(401);
        expect((await post(`/api/gift/${mine}`, {}, { origin: "https://otra.example" })).status).toBe(403);
        const opened = await (await post(`/api/gift/${mine}`, {})).json();
        expect(opened).toMatchObject({ status: "mine", gift: { months: 2 } });
        expect(await (await get(`/api/gift/${mine}`)).json()).toEqual(opened);
        expect(await (await get(`/api/gift/${mine}`, null)).json()).toEqual({ status: "claimed", login: true });

        const theirs = await newGift(p.id, { recipient: stranger });
        const seen = await (await get(`/api/gift/${theirs}`)).text();
        expect(JSON.parse(seen)).toEqual({ status: "other" });
        expect((await post(`/api/gift/${theirs}`, {})).status).toBe(409);
        expect((await get(`/api/gift/${newGiftCode()}`)).status).toBe(404);
        expect((await get("/api/gift/corto")).status).toBe(404);
        await db.subscriptions.endNow((await subsOf(ME)).find((s) => s.planId === p.id)!.id);
    });

    test("avisa de que sustituye solo si ya paga ese mismo plan", async () => {
        const p = await newPlan();
        const other = await newPlan(200, p.service);
        await db.upsertUser(ME);
        await db.applyTbc(ME, 100, "saldo");
        const id = await db.subscriptions.subscribe(ME, p.id, 100);
        const seen = async (plan: string) => (await get(`/api/gift/${await newGift(plan)}`)).json();
        expect(await seen(p.id)).toEqual({ status: "open", replaces: `Plan ${p.id.slice(1)}` });
        expect(await seen(other.id)).toEqual({ status: "open", replaces: null });
        await db.subscriptions.endNow(id);
    });

    test("/login vuelve al regalo solo con un código válido", async () => {
        const code = newGiftCode();
        const back = async (q: string) => new URL((await get(`/login${q}`, null)).headers.get("location")!).searchParams.get("redirect");
        expect(await back(`?gift=${code}`)).toBe(`${ORIGIN}/gift/${code}`);
        expect(await back("?gift=//otra.example")).toBe(`${ORIGIN}/perfil`);
    });

    test("desde el panel: enlace, directo, y errores de duración y destinatario", async () => {
        const p = await newPlan();
        const u = await user();
        const base = { plan: p.id, how: "first", recipient: "", duration: "forever", months: "", until: "" };
        const code = newGiftCode();
        const form = { ...base, code };
        expect((await admin("/admin/regalos", form)).headers.get("location")).toContain(`/admin/regalos/${code}?ok=regalo`);
        // the same form twice makes one gift
        await admin("/admin/regalos", form);
        expect((await sql`select 1 from gifts where plan_id = ${p.id}`).length).toBe(1);
        expect(await (await admin(`/admin/regalos/${code}`)).text()).toContain(`${ORIGIN}/gift/${code}`);
        for (const bad of [
            { how: "first", recipient: u },
            { how: "person" },
            { duration: "months" },
            { duration: "until", until: "2020-01-01" },
            { duration: "until", until: "2027-02-30" },
            { duration: "forever", months: "3" },
            { plan: "no-existe" },
        ]) {
            expect((await admin("/admin/regalos", { ...base, code: newGiftCode(), ...bad })).status).toBe(400);
        }
        const direct = { ...base, code: newGiftCode(), how: "direct", recipient: u };
        expect((await admin("/admin/regalos", direct)).status).toBe(303);
        expect((await subsOf(u))[0]!.gift).toBe(true);
        // they already have it forever: refused, and no gift is left half made
        const again = newGiftCode();
        expect((await admin("/admin/regalos", { ...direct, code: again })).status).toBe(400);
        expect(await db.gifts.get(again)).toBeNull();
        expect(await (await admin(`/admin/usuarios/${u}`)).text()).toContain("Para siempre");
    });
});

describe("descuentos en suscripciones", () => {
    test("rebaja los meses que toca y después vuelve al precio normal", async () => {
        const p = await newPlan(200);
        const u = await user(1000);
        const code = await newCode({ percent: 25, months: 2, target: "subscriptions" });
        await db.subscriptions.subscribe(u, p.id, 200, on("2027-01-10"), code);
        expect(await balance(u)).toBe(850);
        await db.subscriptions.renewDue(on("2027-02-11"));
        expect(await balance(u)).toBe(700);
        await db.subscriptions.renewDue(on("2027-03-11"));
        expect(await balance(u)).toBe(500);
        // xp for what was paid, not for the full price
        expect(await db.community.xp(u)).toBe(500);
        await refused(db.subscriptions.subscribe(u, (await newPlan()).id, 100, on("2027-03-12"), code), "discount");
    });

    test("sin meses, todos rebajados; al pausar y reanudar no se renuevan los ya gastados", async () => {
        const p = await newPlan(100);
        const [always, once] = [await user(100), await user(50)];
        await db.subscriptions.subscribe(always, p.id, 100, on("2027-01-10"), await newCode());
        await db.subscriptions.renewDue(on("2027-02-11"));
        expect(await balance(always)).toBe(0);
        await db.subscriptions.subscribe(once, p.id, 100, on("2027-01-10"), await newCode({ months: 1 }));
        await db.subscriptions.renewDue(on("2027-02-11"));
        await db.subscriptions.renewDue(on("2027-02-20"));
        await db.applyTbc(once, 100, "recarga");
        await db.subscriptions.resume(once, (await subsOf(once))[0]!.id, on("2027-02-21"));
        expect(await balance(once)).toBe(0);
    });

    test("si no llega el saldo, el código no se gasta", async () => {
        const p = await newPlan(100);
        const u = await user(10);
        const code = await newCode();
        await refused(db.subscriptions.subscribe(u, p.id, 100, on("2027-01-10"), code), "insufficient");
        expect((await db.discounts.get(code))!.uses).toBe(0);
    });

    test("límite de usos con dos a la vez, plan equivocado, caducado y desactivado", async () => {
        const [p, q] = [await newPlan(), await newPlan()];
        const one = await newCode({ maxUses: 1, planId: p.id });
        const [a, b] = [await user(500), await user(500)];
        await refused(db.subscriptions.subscribe(a, q.id, 100, new Date(), one), "discount");
        const r = await Promise.allSettled([a, b].map((u) => db.subscriptions.subscribe(u, p.id, 100, new Date(), one)));
        expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
        const c = await user(500);
        await refused(db.subscriptions.subscribe(c, p.id, 100, new Date(), await newCode({ lastDay: "2020-01-01" })), "discount");
        const off = await newCode();
        await db.discounts.setDisabled(off, true);
        await refused(db.subscriptions.subscribe(c, p.id, 100, new Date(), off), "discount");
        await refused(db.subscriptions.subscribe(c, p.id, 100, new Date(), await newCode({ target: "tbc" })), "discount");
        expect(await balance(c)).toBe(500);
    });
});

describe("descuentos al comprar TBC", () => {
    const checkout = (body: object, kind = "ok") => post("/api/stripe/checkout", body, { kind });
    const sessionOf = async (r: Response) => ((await r.json()) as { url: string }).url.split("/").pop()!;
    const hook = async (type: string, object: unknown) => {
        const body = JSON.stringify({ type, data: { object } });
        return app.fetch(new Request(`${ORIGIN}/api/stripe/webhook`, { method: "POST", headers: { "stripe-signature": sign(body, SECRET) }, body }));
    };

    test("se paga menos y llegan los mismos TBC; el uso cuenta al pagar y la devolución cuadra", async () => {
        await db.upsertUser(ME);
        const before = await balance(ME);
        const code = await newCode({ percent: 20, target: "tbc" });
        expect(await (await get(`/api/tbc/discounts/${code.toLowerCase()}`)).json()).toEqual({ code, percent: 20, months: null });
        const id = await sessionOf(await checkout({ pack: "10", code: code.toLowerCase() }));
        expect(stripe.sessions.get(id)!.amount_total).toBe(800);
        expect((await db.discounts.uses(code))[0]!.pending).toBe(true);
        const s = stripe.pay(id);
        expect((await hook("checkout.session.completed", s)).status).toBe(200);
        expect(await balance(ME)).toBe(before + 1075);
        expect((await db.discounts.uses(code))[0]!.pending).toBe(false);
        expect((await checkout({ pack: "10", code })).status).toBe(409);
        const pi = stripe.payments.get(s.payment_intent)!;
        pi.latest_charge.amount_refunded = 800;
        await hook("charge.refunded", { payment_intent: s.payment_intent });
        expect(await balance(ME)).toBe(before);
    });

    test("volver a empezar cierra el pago anterior, así no vale dos veces", async () => {
        const code = await newCode({ target: "tbc" });
        const first = await sessionOf(await checkout({ pack: "5", code }));
        const second = await sessionOf(await checkout({ pack: "20", code }));
        expect([stripe.sessions.get(first)!.status, stripe.sessions.get(second)!.status]).toEqual(["expired", "open"]);
        // paid in the first tab just before starting again: not reused
        const other = await newCode({ target: "tbc" });
        const paid = await sessionOf(await checkout({ pack: "5", code: other }));
        stripe.pay(paid);
        expect((await checkout({ pack: "5", code: other })).status).toBe(409);
    });

    test("no baja del mínimo de Stripe, y sin código el precio es el de siempre", async () => {
        const code = await newCode({ percent: 90, target: "tbc" });
        expect((await checkout({ euros: 4, code })).status).toBe(409);
        const id = await sessionOf(await checkout({ euros: 5, code }));
        expect(stripe.sessions.get(id)!.amount_total).toBe(50);
        expect((await checkout({ pack: "5", code: "NO-EXISTE" })).status).toBe(409);
        const plain = await sessionOf(await checkout({ pack: "5" }));
        expect([stripe.sessions.get(plain)!.amount_total, stripe.sessions.get(plain)!.metadata.discount]).toEqual([500, undefined]);
    });

    test("consultar un código pide sesión", async () => {
        expect((await get(`/api/tbc/discounts/${await newCode()}`, null)).status).toBe(401);
        expect((await get("/api/tbc/discounts/NADA")).status).toBe(404);
    });

    test("el panel crea códigos y rechaza los que no valen", async () => {
        const base = { code: "navidad26", percent: "30", target: "all", plan: "", months: "1", max_uses: "", until: "" };
        expect((await admin("/admin/descuentos", base)).headers.get("location")).toContain("/admin/descuentos/NAVIDAD26");
        expect((await admin("/admin/descuentos", base)).status).toBe(400);
        for (const bad of [{ percent: "0" }, { percent: "91" }, { code: "ñu" }, { max_uses: "0" }, { target: "x" }, { until: "ayer" }]) {
            expect((await admin("/admin/descuentos", { ...base, code: "OTRO", ...bad })).status).toBe(400);
        }
        expect((await admin("/admin/descuentos/NAVIDAD26")).status).toBe(200);
    });
});

describe("nivel de la comunidad", () => {
    test("cada nivel cuesta más, todos tienen nombre y las insignias van en orden", () => {
        for (let l = 2; l < MAX_LEVEL; l++) expect(xpAt(l + 1) - xpAt(l)).toBeGreaterThan(xpAt(l) - xpAt(l - 1));
        expect(new Set(LEVEL_NAMES).size).toBe(MAX_LEVEL);
        expect(BADGES.map((b) => b.from)).toEqual([...BADGES.map((b) => b.from)].sort((a, b) => a - b));
        expect([levelOf(0).level, levelOf(99).level, levelOf(100).level, levelOf(299).level, levelOf(300).level]).toEqual([1, 1, 2, 2, 3]);
        const top = levelOf(xpAt(MAX_LEVEL) + 1);
        expect([top.level, top.nextXp, badgeOf(top.level).id]).toEqual([MAX_LEVEL, null, "eterna"]);
    });

    test("gastar TBC suma XP una vez; con xp: false no suma, y los abonos y ajustes tampoco", async () => {
        const u = await user(1000);
        const charge = (reference: string, extra = {}) => service(`${u}/charge`, { amount: 150, reason: "r", reference, ...extra });
        await charge("a");
        await charge("a");
        expect(await db.community.xp(u)).toBe(150);
        await charge("b", { xp: false });
        expect(await db.community.xp(u)).toBe(150);
        expect((await charge("c", { xp: "no" })).status).toBe(400);
    });

    test("un servicio suma XP: idempotente, con tope y con aviso al subir", async () => {
        const u = `7${"9".repeat(17)}`;
        const add = (amount: number, reference: string) => service(`${u}/xp`, { amount, reason: "evento", reference });
        const first = await (await add(100, "1")).json();
        expect(first).toMatchObject({ id: u, xp: 100, level: 2, name: LEVEL_NAMES[1], levelXp: 100, nextXp: 300, levelUp: true, applied: true });
        expect(first.badge.image).toBe(`${ORIGIN}/api/tbc/badges/semilla.png`);
        expect(await (await add(100, "1")).json()).toMatchObject({ xp: 100, levelUp: false, applied: false });
        expect((await add(50, "1")).status).toBe(409);
        expect((await add(501, "2")).status).toBe(422);
        expect((await add(-5, "3")).status).toBe(400);
        expect(await (await service(`${u}/level`)).json()).toMatchObject({ id: u, xp: 100, level: 2 });
        await sql`update services set can_xp = false where id = 'bot'`;
        expect((await add(1, "4")).status).toBe(403);
        await sql`update services set can_xp = true where id = 'bot'`;
    });

    test("las insignias se ven sin clave y desde otras webs", async () => {
        const { badges } = await (await get("/api/tbc/badges", null)).json();
        expect(badges.length).toBe(BADGES.length);
        expect(badges[2]).toEqual({
            id: "taza", name: "Taza", fromLevel: 10, toLevel: 14,
            image: `${ORIGIN}/api/tbc/badges/taza.png`, svg: `${ORIGIN}/api/tbc/badges/taza.svg`,
        });
        expect(badges.at(-1).toLevel).toBe(MAX_LEVEL);
        for (const [file, type] of [["taza.png", "image/png"], ["taza.svg", "image/svg+xml"], ["taza", "image/png"]]) {
            const r = await get(`/api/tbc/badges/${file}`, null);
            expect([r.status, r.headers.get("content-type"), r.headers.get("cross-origin-resource-policy")]).toEqual([200, type!, "cross-origin"]);
        }
        for (const bad of ["nada.png", "taza.gif", "..%2fadmin%2findex.png"]) expect((await get(`/api/tbc/badges/${bad}`, null)).status).toBe(404);
        expect((await post("/api/tbc/badges", {}, { kind: null })).status).toBe(405);
    });

    test("dos a la vez suman las dos", async () => {
        const u = await user();
        await Promise.all([1, 2, 3, 4].map((n) => service(`${u}/xp`, { amount: 10, reason: "r", reference: `r${n}` })));
        expect(await db.community.xp(u)).toBe(40);
    });

    test("el admin quita XP sin bajar de 0, y el libro no se puede cambiar", async () => {
        const u = await user();
        await service(`${u}/xp`, { amount: 50, reason: "r", reference: "1" });
        const adjust = (delta: string) => admin(`/admin/usuarios/${u}/xp`, { delta, reason: "corrección", nonce: crypto.randomUUID(), confirm: "1" });
        expect((await adjust("-60")).status).toBe(400);
        expect((await adjust("-20")).status).toBe(303);
        expect(await db.community.xp(u)).toBe(30);
        for (const q of [sql`update xp_events set delta = 1`, sql`delete from xp_events`, sql`truncate xp_events`]) await expect(q.then(() => 0)).rejects.toThrow();
    });

    test("/api/tbc/me lleva el nivel", async () => {
        expect((await (await get("/api/tbc/me")).json()).level).toMatchObject({ level: expect.any(Number), badge: { id: expect.any(String) } });
    });
});
