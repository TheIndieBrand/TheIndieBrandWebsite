import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMigrations } from "../scripts/migrate.ts";
import { createApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { createDb, type Db } from "../src/server/db/index.ts";
import { accessUntil } from "../src/server/db/subscriptions.ts";
import { ADMIN_SLOT } from "../src/server/tbc/index.ts";
import { hashKey, newKey } from "../src/server/tbc/keys.ts";
import { startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

const ORIGIN = "http://localhost:3000";
const DAY = 24 * 60 * 60 * 1000;
let fake: FakeLogin;
let pg: TestPostgres | null = null;
let sql: SQL;
let db: Db;
let app: ReturnType<typeof createApp>;
const keys: Record<string, string> = {};
const dist = mkdtempSync(path.join(tmpdir(), "tib-subs-dist-"));
mkdirSync(path.join(dist, "admin"));
writeFileSync(path.join(dist, "404.html"), "<!doctype html><title>404</title>");
writeFileSync(path.join(dist, "admin", "index.html"), `<!doctype html><title>Panel</title>${ADMIN_SLOT}`);

const on = (s: string) => new Date(`${s}T12:00:00Z`);
let last = 0;
async function user(tbc: number): Promise<string> {
    const id = `8${String(++last).padStart(17, "0")}`;
    await db.applyTbc(id, tbc, "saldo", undefined, { createUser: true });
    return id;
}
const balance = async (id: string) => Number((await sql`select tbc from users where discord_id = ${id}`)[0].tbc);
const charges = async (id: string) => (await sql`select 1 from tbc_transactions where discord_id = ${id} and reference like 'sub:%'`).length;
const only = async (id: string) => (await db.subscriptions.ofUser(id))[0]!;
const day = (d: Date | null) => d!.toISOString().slice(0, 10);

const post = (p: string, body: unknown, opts: { kind?: string | null; origin?: string } = {}) =>
    app.fetch(
        new Request(`${ORIGIN}${p}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                origin: opts.origin ?? ORIGIN,
                ...(opts.kind === null ? {} : { cookie: `session=${tokenFor(opts.kind ?? "ok")}` }),
            },
            body: JSON.stringify(body),
        }),
    );
const get = (p: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${ORIGIN}${p}`, { headers }));
const admin = (p: string, form?: Record<string, string>, kind = "ok") =>
    app.fetch(
        new Request(`${ORIGIN}${p}`, {
            method: form ? "POST" : "GET",
            headers: { cookie: `session=${tokenFor(kind)}`, origin: ORIGIN, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
            body: form ? new URLSearchParams(form).toString() : undefined,
        }),
    );

beforeAll(async () => {
    fake = startFakeLogin();
    pg = await startPostgres();
    if (!pg) throw new Error("hace falta PostgreSQL de pruebas");
    await runMigrations(pg.url);
    sql = new SQL({ url: pg.url, max: 1 });
    db = createDb(pg.url);
    app = createApp({ ...loadConfig({}), distDir: dist, siteUrl: ORIGIN, loginUrl: fake.url, databaseUrl: pg.url, admins: new Set([USERS.ok.id]) });
    for (const id of ["uno", "dos"]) {
        await sql`insert into services (id, name, created_by) values (${id}, ${id}, 'test')`;
        keys[id] = newKey();
        await sql`insert into service_keys (service_id, key_hash, hint, created_by) values (${id}, ${hashKey(keys[id]!)}, 'x', 'test')`;
        await db.subscriptions.createPlan({ id: `${id}-plan`, serviceId: id, name: `Plan ${id}`, description: "", price: 100 }, "test");
    }
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    await sql?.close();
    await pg?.stop();
    fake.stop();
    rmSync(dist, { recursive: true, force: true });
}, 30_000);

describe("renovaciones", () => {
    test("cobra al suscribirse y cada mes, sin correr los días a final de mes", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-31"));
        expect(await balance(u)).toBe(900);
        const ends = [day((await only(u)).periodEnd)];
        for (const d of ["2027-02-28", "2027-03-31", "2027-04-30"]) {
            await db.subscriptions.renewDue(new Date(on(d).getTime() + DAY / 2));
            ends.push(day((await only(u)).periodEnd));
        }
        expect(ends).toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
        expect(await balance(u)).toBe(600);
    });

    test("muchas renovaciones a la vez cobran una sola", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-10"));
        await Promise.all(Array.from({ length: 12 }, () => db.subscriptions.renewDue(on("2027-02-11"))));
        expect(await charges(u)).toBe(2);
        expect(await balance(u)).toBe(800);
    });

    test("antes de acabar el mes no cobra", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-10"));
        await db.subscriptions.renewDue(on("2027-02-09"));
        expect(await charges(u)).toBe(1);
    });

    test("sin saldo: margen, y si recarga a tiempo sigue desde el día original", async () => {
        const u = await user(150);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-10"));
        const at = on("2027-02-11");
        await db.subscriptions.renewDue(at);
        let s = await only(u);
        expect(s.status).toBe("past_due");
        expect(accessUntil(s, at)).toEqual(on("2027-02-13"));
        expect(await balance(u)).toBe(50);
        await db.applyTbc(u, 100, "recarga");
        await db.subscriptions.renewDue(on("2027-02-12"));
        s = await only(u);
        expect([s.status, day(s.periodEnd)]).toEqual(["active", "2027-03-10"]);
        expect(await balance(u)).toBe(50);
    });

    test("sin saldo 3 días: se pausa, recargar no cobra solo, y reanudar conserva el precio", async () => {
        const u = await user(100);
        await db.subscriptions.createPlan({ id: "sube", serviceId: "uno", name: "Sube", description: "", price: 100 }, "test");
        await db.subscriptions.subscribe(u, "sube", 100, on("2027-01-10"));
        await db.subscriptions.renewDue(on("2027-02-11"));
        await db.subscriptions.renewDue(on("2027-02-13"));
        let s = await only(u);
        expect(s.status).toBe("paused");
        expect(accessUntil(s, on("2027-02-13"))).toBeNull();
        await expect(db.subscriptions.resume(u, s.id, on("2027-02-14"))).rejects.toMatchObject({ code: "insufficient" });
        expect((await only(u)).status).toBe("paused");

        await db.applyTbc(u, 500, "recarga");
        await db.subscriptions.renewDue(on("2027-02-15"));
        expect(await balance(u)).toBe(500);
        await db.subscriptions.updatePlan({ id: "sube", name: "Sube", description: "", price: 400 });
        expect(await db.subscriptions.resume(u, s.id, on("2027-02-20"))).toBe(true);
        s = await only(u);
        expect([s.status, s.price, day(s.periodEnd)]).toEqual(["active", 100, "2027-03-20"]);
        expect(await balance(u)).toBe(400);
    });

    test("si el servidor estuvo caído más que el margen, no cobra un mes pasado", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-10"));
        await db.subscriptions.renewDue(on("2027-05-01"));
        expect((await only(u)).status).toBe("paused");
        expect(await charges(u)).toBe(1);
    });

    test("con el servicio desactivado no renueva", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "dos-plan", 100, on("2027-01-10"));
        await sql`update services set disabled_at = now() where id = 'dos'`;
        await db.subscriptions.renewDue(on("2027-02-11"));
        await sql`update services set disabled_at = null where id = 'dos'`;
        expect((await only(u)).status).toBe("past_due");
        expect(await charges(u)).toBe(1);
    });

    test("retirar el plan conserva a los suscritos y cierra las altas", async () => {
        const [u, otro] = [await user(1000), await user(1000)];
        await db.subscriptions.createPlan({ id: "viejo", serviceId: "uno", name: "Viejo", description: "", price: 100 }, "test");
        await db.subscriptions.subscribe(u, "viejo", 100, on("2027-01-10"));
        await db.subscriptions.setPlanRetired("viejo", true);
        await db.subscriptions.renewDue(on("2027-02-11"));
        expect(await charges(u)).toBe(2);
        await expect(db.subscriptions.subscribe(otro, "viejo", 100)).rejects.toMatchObject({ code: "unavailable" });
    });
});

describe("cancelar", () => {
    test("conserva el mes pagado, se puede deshacer gratis y al final no cobra", async () => {
        const u = await user(1000);
        await db.subscriptions.subscribe(u, "uno-plan", 100, on("2027-01-10"));
        const { id } = await only(u);
        await db.subscriptions.cancel(u, id, on("2027-01-15"));
        expect(accessUntil(await only(u), on("2027-01-20"))).toEqual(on("2027-02-10"));
        await db.subscriptions.resume(u, id, on("2027-01-16"));
        expect((await only(u)).cancelledAt).toBeNull();
        expect(await charges(u)).toBe(1);
        await db.subscriptions.cancel(u, id, on("2027-01-17"));
        await db.subscriptions.renewDue(on("2027-02-11"));
        expect(await db.subscriptions.ofUser(u)).toEqual([]);
        expect(await charges(u)).toBe(1);
    });

    test("nadie cancela ni reanuda la de otro", async () => {
        const [u, otro] = [await user(1000), await user(1000)];
        await db.subscriptions.subscribe(u, "uno-plan", 100);
        const { id } = await only(u);
        expect(await db.subscriptions.cancel(otro, id)).toBe(false);
        expect(await db.subscriptions.resume(otro, id)).toBe(false);
        expect((await only(u)).cancelledAt).toBeNull();
    });
});

describe("altas", () => {
    test("doble clic: una sola suscripción y un solo cobro", async () => {
        const u = await user(1000);
        const r = await Promise.allSettled(Array.from({ length: 10 }, () => db.subscriptions.subscribe(u, "uno-plan", 100)));
        expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
        expect(await balance(u)).toBe(900);
    });

    test("sin saldo o con otro precio no deja nada a medias", async () => {
        const u = await user(99);
        await expect(db.subscriptions.subscribe(u, "uno-plan", 100)).rejects.toMatchObject({ code: "insufficient" });
        await expect(db.subscriptions.subscribe(u, "uno-plan", 50)).rejects.toMatchObject({ code: "price_changed" });
        expect(await db.subscriptions.ofUser(u)).toEqual([]);
        expect(await balance(u)).toBe(99);
    });
});

describe("rutas", () => {
    test("el usuario se suscribe, el servicio lo ve y otro servicio no", async () => {
        const id = USERS.ok2.id;
        const as = { kind: "ok2" };
        const route = "/api/tbc/me/subscriptions";
        const body = { plan: "uno-plan", price: 100 };
        expect((await post(route, body, { kind: null })).status).toBe(401);
        expect((await post(route, body, { ...as, origin: "https://otra.example" })).status).toBe(403);
        expect((await post(route, body, as)).status).toBe(402);
        await db.applyTbc(id, 300, "saldo", undefined, { createUser: true });
        expect((await post(route, { plan: "uno-plan", price: 1 }, as)).status).toBe(409);
        expect((await post(route, { plan: "no-existe", price: 1 }, as)).status).toBe(404);
        expect((await post(route, body, as)).status).toBe(200);
        expect((await post(route, body, as)).status).toBe(409);

        const ask = async (svc: string) => (await get(`/api/tbc/users/${id}/subscription`, { authorization: `Bearer ${keys[svc]}` })).json();
        expect(await ask("uno")).toMatchObject({ id, active: true, plan: "uno-plan", status: "active", cancelled: false });
        expect(await ask("dos")).toEqual({ id, active: false, plan: null, status: null, until: null, cancelled: false, gift: false });
        expect((await get(`/api/tbc/users/${id}/subscription`)).status).toBe(401);

        const me = await (await get("/api/tbc/me", { cookie: `session=${tokenFor("ok2")}` })).json();
        expect(me.balance).toBe(200);
        expect(me.subscriptions).toHaveLength(1);
        expect((await post(`${route}/${me.subscriptions[0].id}/cancel`, {}, as)).status).toBe(200);
        expect(await ask("uno")).toMatchObject({ active: true, cancelled: true });
        expect((await post(`${route}/${me.subscriptions[0].id}/cancel`, {}, { kind: "ok" })).status).toBe(404);
    });

    test("el plan es público mientras se ofrece", async () => {
        expect(await (await get("/api/tbc/plans/uno-plan")).json()).toEqual({ id: "uno-plan", name: "Plan uno", description: "", price: 100, service: "uno", logo: null });
        expect((await get("/api/tbc/plans/nada")).status).toBe(404);
    });

    test("/login vuelve al plan, y solo a un plan", async () => {
        const back = async (q: string) => new URL((await get(`/login${q}`)).headers.get("location")!).searchParams.get("redirect");
        expect(await back("?plan=uno-plan")).toBe(`${ORIGIN}/suscribirse/?plan=uno-plan`);
        expect(await back("?plan=//otra.example")).toBe(`${ORIGIN}/perfil`);
    });

    test("el administrador crea, edita y retira planes, y termina una suscripción", async () => {
        const form = { id: "nuevo", name: "<b>Nuevo</b>", description: "", price: "250" };
        expect((await admin("/admin/servicios/uno/planes", form, "ok2")).status).toBe(404);
        expect((await admin("/admin/servicios/uno/planes", { ...form, price: "0" })).status).toBe(400);
        expect((await admin("/admin/servicios/uno/planes", form)).headers.get("location")).toBe("/admin/planes/nuevo?ok=plan");
        expect((await admin("/admin/servicios/uno/planes", form)).status).toBe(400);
        const html = await (await admin("/admin/planes/nuevo")).text();
        expect(html).toContain("/suscribirse/?plan=nuevo");
        expect(html).not.toContain("<b>Nuevo</b>");
        expect((await admin("/admin/planes/nuevo", { ...form, name: "Nuevo", price: "300" })).status).toBe(303);
        expect((await db.subscriptions.plan("nuevo"))!.price).toBe(300);

        const u = await user(300);
        await db.subscriptions.subscribe(u, "nuevo", 300);
        expect((await admin("/admin/planes/nuevo/estado", { retired: "1", confirm: "1" })).status).toBe(303);
        expect((await get("/api/tbc/plans/nuevo")).status).toBe(404);
        expect(await (await admin(`/admin/usuarios/${u}`)).text()).toContain("Nuevo");
        const { id } = await only(u);
        expect((await admin(`/admin/suscripciones/${id}/terminar`, {})).status).toBe(400);
        expect((await admin(`/admin/suscripciones/${id}/terminar`, { confirm: "1" })).status).toBe(303);
        expect(await db.subscriptions.ofUser(u)).toEqual([]);
    });
});
