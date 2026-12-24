import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMigrations } from "../scripts/migrate.ts";
import { createApp } from "../src/server/app.ts";
import { loadConfig, parseBot } from "../src/server/config.ts";
import { createDb, type Db } from "../src/server/db/index.ts";
import { MAX_LOGO } from "../src/server/tbc/logos.ts";
import { ADMIN_SLOT } from "../src/server/tbc/index.ts";
import { startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

const ORIGIN = "http://localhost:3000";
const DAY = 24 * 60 * 60 * 1000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("logo")]);

let fake: FakeLogin;
let pg: TestPostgres | null = null;
let sql: SQL;
let db: Db;
let app: ReturnType<typeof createApp>;
let other: ReturnType<typeof createApp>;
let config: Parameters<typeof createApp>[0];

// fake discord. `answer` changes what it says to a new message
type Call = { path: string; auth: string | null; body: any };
let calls: Call[] = [];
let answer: (path: string) => Response | null = () => null;
const discord = Bun.serve({
    port: 0,
    async fetch(req) {
        const p = new URL(req.url).pathname;
        calls.push({ path: p, auth: req.headers.get("authorization"), body: await req.json() });
        return answer(p) ?? Response.json({ id: "100000000000000001" });
    },
});
const messages = () => calls.filter((c) => c.path.endsWith("/messages"));

const dist = mkdtempSync(path.join(tmpdir(), "tib-bot-dist-"));
mkdirSync(path.join(dist, "admin"));
writeFileSync(path.join(dist, "404.html"), "<!doctype html><title>404</title>");
writeFileSync(path.join(dist, "admin", "index.html"), `<!doctype html><title>Panel</title>${ADMIN_SLOT}`);

let last = 0;
async function user(tbc: number): Promise<string> {
    const id = `7${String(++last).padStart(17, "0")}`;
    await db.applyTbc(id, tbc, "saldo", undefined, { createUser: true });
    return id;
}
const notices = (id: string) => sql`select kind, reference, text, attempts, result, retry_at from notices where discord_id = ${id} order by id`;
const get = (p: string) => app.fetch(new Request(`${ORIGIN}${p}`));
const admin = (p: string, body?: BodyInit, opts: { kind?: string; origin?: string } = {}) =>
    app.fetch(new Request(`${ORIGIN}${p}`, { method: body === undefined ? "GET" : "POST", headers: { cookie: `session=${tokenFor(opts.kind ?? "ok")}`, origin: opts.origin ?? ORIGIN }, body }));

beforeAll(async () => {
    fake = startFakeLogin();
    pg = await startPostgres();
    if (!pg) throw new Error("hace falta PostgreSQL de pruebas");
    await runMigrations(pg.url);
    sql = new SQL({ url: pg.url, max: 1 });
    db = createDb(pg.url);
    config = {
        ...loadConfig({}),
        distDir: dist,
        siteUrl: ORIGIN,
        loginUrl: fake.url,
        databaseUrl: pg.url,
        admins: new Set([USERS.ok.id]),
        bot: { token: "de-prueba", apiUrl: discord.url.origin },
    };
    app = createApp(config);
    other = createApp(config);
    for (const id of ["uno", "dos"]) {
        await sql`insert into services (id, name, created_by) values (${id}, ${`Servicio ${id}`}, 'test')`;
        await db.subscriptions.createPlan({ id: `${id}-plan`, serviceId: id, name: `Plan ${id}`, description: "", price: 80 }, "test");
    }
}, 60_000);

beforeEach(async () => {
    calls = [];
    answer = () => null;
    await sql`update notices set done_at = now(), result = 'sent' where done_at is null`;
});

afterAll(async () => {
    await Promise.all([app?.close(), other?.close(), db?.close(), sql?.close()]);
    await discord.stop(true);
    fake?.stop();
    await pg?.stop();
    rmSync(dist, { recursive: true, force: true });
});

describe("cuándo se avisa", () => {
    // renewed today, a month after subscribing
    const start = new Date(Date.now() - 35 * DAY);
    const due = async (id: string) => (await db.subscriptions.ofUser(id))[0]!.periodEnd!;

    test("sin saldo al renovar: un aviso, y otro al pausarse", async () => {
        const id = await user(100);
        await db.subscriptions.subscribe(id, "uno-plan", 80, start);
        const end = await due(id);
        await db.subscriptions.renewDue(new Date(end.getTime() + 1000));
        await db.subscriptions.renewDue(new Date(end.getTime() + DAY));
        let rows = await notices(id);
        expect(rows.map((n: any) => n.kind)).toEqual(["renewal"]);
        expect(rows[0].text).toContain("**Plan uno** (Servicio uno): cuesta 80 TBC");
        await db.subscriptions.renewDue(new Date(end.getTime() + 4 * DAY));
        await db.subscriptions.renewDue(new Date(end.getTime() + 5 * DAY));
        rows = await notices(id);
        expect(rows.map((n: any) => n.kind)).toEqual(["renewal", "paused"]);
    });

    test("si se renueva, o si el servicio está desactivado, no se avisa", async () => {
        const [paid, off] = [await user(160), await user(100)];
        await db.subscriptions.subscribe(paid, "uno-plan", 80, start);
        await db.subscriptions.subscribe(off, "dos-plan", 80, start);
        await sql`update services set disabled_at = now() where id = 'dos'`;
        const end = await due(off);
        await db.subscriptions.renewDue(new Date(end.getTime() + 1000));
        await db.subscriptions.renewDue(new Date(end.getTime() + 4 * DAY));
        await sql`update services set disabled_at = null where id = 'dos'`;
        expect((await db.subscriptions.ofUser(off))[0]!.status).toBe("paused");
        expect((await notices(off)).length).toBe(0);
        // 160 XP: only the level up
        expect((await notices(paid)).map((n: any) => n.kind)).toEqual(["level"]);
    });

    test("cada nivel se cuenta una vez, aunque baje y vuelva", async () => {
        const id = await user(1);
        const xp = (delta: number, reference: string) => db.community.addXp({ discordId: id, delta, reason: "evento", reference, actor: "test" });
        await xp(50, "a");
        expect((await notices(id)).length).toBe(0);
        await xp(60, "b");
        await xp(60, "b");
        await xp(-60, "c");
        await xp(60, "d");
        await xp(1000, "e");
        expect((await notices(id)).map((n: any) => n.reference)).toEqual(["level:2", "level:5"]);
    });
});

describe("envío", () => {
    const levelUp = async () => {
        const id = await user(1);
        await db.community.addXp({ discordId: id, delta: 100, reason: "evento", reference: "x", actor: "test" });
        return id;
    };

    test("abre la conversación y manda el mensaje, sin menciones", async () => {
        const id = await levelUp();
        await app.sendNotices();
        expect(calls.map((c) => c.path)).toEqual(["/users/@me/channels", "/channels/100000000000000001/messages"]);
        expect(calls[0]).toMatchObject({ auth: "Bot de-prueba", body: { recipient_id: id } });
        expect(calls[1]!.body).toMatchObject({ allowed_mentions: { parse: [] }, enforce_nonce: true });
        expect(calls[1]!.body.content).toBe(`Has subido al nivel 2 de la comunidad de The Indie Brand: **Brote**.\n${ORIGIN}/perfil/`);
        expect((await notices(id))[0].result).toBe("sent");
        await app.sendNotices();
        expect(messages().length).toBe(1);
    });

    test("dos servidores a la vez no lo mandan dos veces", async () => {
        for (let i = 0; i < 6; i++) await levelUp();
        await Promise.all([app.sendNotices(), other.sendNotices(), app.sendNotices()]);
        expect(messages().length).toBe(6);
        expect(new Set(messages().map((m) => m.body.nonce)).size).toBe(6);
    });

    test("si no se le puede escribir, no se insiste", async () => {
        const id = await levelUp();
        answer = (p) => (p.endsWith("/messages") ? Response.json({ code: 50007 }, { status: 403 }) : null);
        await app.sendNotices();
        await app.sendNotices();
        expect(messages().length).toBe(1);
        expect((await notices(id))[0].result).toBe("blocked");
    });

    test("si Discord pide esperar, se para y se manda después", async () => {
        const id = await levelUp();
        await levelUp();
        const app = createApp(config);
        answer = () => Response.json({ retry_after: 30.5, global: false }, { status: 429 });
        await app.sendNotices();
        expect(calls.length).toBe(1);
        const [n] = await notices(id);
        expect([n.attempts, n.result]).toEqual([0, null]);
        expect(new Date(n.retry_at).getTime() - Date.now()).toBeGreaterThan(25_000);
        await sql`update notices set retry_at = null where discord_id = ${id}`;
        answer = () => null;
        await app.sendNotices();
        expect(calls.length).toBe(1);
        await other.sendNotices();
        expect(messages().length).toBe(2);
        await app.close();
    });

    test("con un fallo de Discord se reintenta, hasta cinco veces", async () => {
        const id = await levelUp();
        answer = () => new Response("", { status: 502 });
        for (let i = 0; i < 7; i++) {
            await app.sendNotices();
            await sql`update notices set retry_at = null where discord_id = ${id}`;
        }
        expect(calls.length).toBe(5);
        expect((await notices(id))[0].result).toBe("failed");
    });

    test("lo de hace más de un día ya no se manda", async () => {
        const id = await levelUp();
        await sql`update notices set created_at = now() - interval '25 hours' where discord_id = ${id}`;
        await app.sendNotices();
        expect(calls.length).toBe(0);
    });

    test("en local nunca escribe a gente real", () => {
        expect(parseBot({ DISCORD_BOT_TOKEN: "a" }, "http://localhost:3000")).toBeUndefined();
        expect(parseBot({ DISCORD_BOT_TOKEN: "a", DISCORD_BOT_API_URL: "http://x" }, "https://theindiebrand.es")).toEqual({ token: "a" });
        expect(parseBot({}, "https://theindiebrand.es")).toBeUndefined();
    });
});

describe("planes y logos", () => {
    test("poner, ver, cambiar y quitar un logo", async () => {
        expect((await (await get("/api/tbc/plans/uno-plan")).json()).logo).toBeNull();
        expect((await admin("/admin/planes/uno-plan/logo", PNG)).status).toBe(200);
        const { logo } = await (await get("/api/tbc/plans/uno-plan")).json();
        expect(logo).toStartWith(`${ORIGIN}/api/tbc/plans/uno-plan/logo?v=`);
        const r = await get(logo.slice(ORIGIN.length));
        expect([r.status, r.headers.get("content-type"), r.headers.get("cross-origin-resource-policy")]).toEqual([200, "image/png", "cross-origin"]);
        expect(r.headers.get("cache-control")).toContain("immutable");
        expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true);
        expect((await get("/api/tbc/plans/uno-plan/logo?v=otro")).headers.get("cache-control")).not.toContain("immutable");
        expect(await (await admin("/admin/planes/uno-plan")).text()).toContain("Quitar logo");

        await admin("/admin/planes/uno-plan/logo", Buffer.concat([PNG, Buffer.from("2")]));
        expect((await (await get("/api/tbc/plans/uno-plan")).json()).logo).not.toBe(logo);
        expect((await admin("/admin/planes/uno-plan/sin-logo", new URLSearchParams())).status).toBe(303);
        expect((await get("/api/tbc/plans/uno-plan/logo")).status).toBe(404);
    });

    test("solo imágenes pequeñas, del administrador y desde la web", async () => {
        const url = "/admin/planes/uno-plan/logo";
        expect((await admin(url, "<svg onload='alert(1)'/>")).status).toBe(400);
        expect((await admin(url, "")).status).toBe(400);
        expect((await admin(url, Buffer.concat([PNG, Buffer.alloc(MAX_LOGO)]))).status).toBe(400);
        expect((await admin(url, Buffer.concat([PNG, Buffer.alloc(MAX_LOGO - PNG.length)]))).status).toBe(200);
        expect((await admin(url, PNG, { origin: "https://evil.example" })).status).toBe(403);
        expect((await admin(url, PNG, { kind: "ok2" })).status).toBe(404);
        expect((await admin("/admin/planes/nada/logo", PNG)).status).toBe(404);
        await admin("/admin/planes/uno-plan/sin-logo", new URLSearchParams());
    });

    test("la lista solo enseña lo que se puede contratar", async () => {
        const ids = async () => (await (await get("/api/tbc/plans")).json()).plans.map((p: any) => p.id);
        expect(await ids()).toEqual(["dos-plan", "uno-plan"]);
        const [first] = (await (await get("/api/tbc/plans")).json()).plans;
        expect(first).toEqual({ id: "dos-plan", name: "Plan dos", description: "", price: 80, service: "Servicio dos", logo: null });
        await db.subscriptions.setPlanRetired("uno-plan", true);
        await sql`update services set disabled_at = now() where id = 'dos'`;
        expect(await ids()).toEqual([]);
        await db.subscriptions.setPlanRetired("uno-plan", false);
        await sql`update services set disabled_at = null where id = 'dos'`;
    });
});
