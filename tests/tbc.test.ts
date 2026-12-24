import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../src/server/app.ts";
import { loadConfig, parseAdmins, type Config } from "../src/server/config.ts";
import { newGiftCode } from "../src/server/db/gifts.ts";
import { createDb } from "../src/server/db/index.ts";
import { ADMIN_SLOT } from "../src/server/tbc/index.ts";
import { bearerKey, hashKey, keyHint, newKey } from "../src/server/tbc/keys.ts";
import { esc } from "../src/server/tbc/views.ts";
import { runMigrations } from "../scripts/migrate.ts";
import { startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

const ORIGIN = "http://localhost:3000";
const ADMIN = USERS.ok.id;
const OTHER = USERS.ok2.id;

let fake: FakeLogin;
let pg: TestPostgres | null = null;
let sql: SQL;
const dist = mkdtempSync(path.join(tmpdir(), "tib-tbc-dist-"));
writeFileSync(path.join(dist, "404.html"), "<!doctype html><title>404</title><p>pagina-404</p>");
mkdirSync(path.join(dist, "admin"));
writeFileSync(path.join(dist, "admin", "index.html"), `<!doctype html><title>Panel</title><header>cabecera-web</header>${ADMIN_SLOT}`);

const apps: { close(): Promise<void> | void }[] = [];
// the test PostgreSQL accepts few connections
const byUrl = new Map<string, ReturnType<typeof createApp>>();
function tbcApp(databaseUrl = pg!.url) {
    const cached = byUrl.get(databaseUrl);
    if (cached) return cached;
    const config: Config = {
        ...loadConfig({}),
        distDir: dist,
        siteUrl: ORIGIN,
        loginUrl: fake.url,
        loginTimeoutMs: 500,
        databaseUrl,
        admins: new Set([ADMIN]),
    };
    const a = createApp(config);
    apps.push(a);
    byUrl.set(databaseUrl, a);
    return a;
}

type App = ReturnType<typeof createApp>;

function adminGet(a: App, p: string, kind: string | null = "ok") {
    return a.fetch(new Request(`${ORIGIN}${p}`, { headers: kind ? { cookie: `session=${tokenFor(kind)}` } : {} }));
}

function adminPost(a: App, p: string, form: Record<string, string>, opts: { kind?: string; origin?: string | null } = {}) {
    const headers: Record<string, string> = {
        cookie: `session=${tokenFor(opts.kind ?? "ok")}`,
        "content-type": "application/x-www-form-urlencoded",
    };
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    return a.fetch(new Request(`${ORIGIN}${p}`, { method: "POST", headers, body: new URLSearchParams(form).toString() }));
}

function api(a: App, p: string, opts: { key?: string; body?: unknown; method?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.key) headers.authorization = `Bearer ${opts.key}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    return a.fetch(
        new Request(`${ORIGIN}${p}`, {
            method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
            headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        }),
    );
}

async function serviceWithKey(a: App, id: string, perms: { read?: boolean; charge?: boolean; credit?: boolean; maxCharge?: string; maxCredit?: string }) {
    const form: Record<string, string> = { id, name: `Servicio ${id}`, max_credit: perms.maxCredit ?? "0", max_charge: perms.maxCharge ?? "" };
    if (perms.read) form.can_read = "1";
    if (perms.charge) form.can_charge = "1";
    if (perms.credit) form.can_credit = "1";
    const created = await adminPost(a, "/admin/servicios", form);
    expect(created.status).toBe(303);
    const r = await adminPost(a, `/admin/servicios/${id}/claves`, {});
    expect(r.status).toBe(200);
    const key = /tibk_[A-Za-z0-9_-]{43}/.exec(await r.text())?.[0];
    expect(key).toBeDefined();
    return key!;
}

const uid = (n: number) => `9${String(n).padStart(17, "0")}`;

beforeAll(async () => {
    fake = startFakeLogin();
    pg = await startPostgres();
    if (!pg) {
        console.warn("AVISO: sin PostgreSQL de pruebas; se saltan las pruebas de TBC.");
        return;
    }
    await runMigrations(pg.url);
    sql = new SQL({ url: pg.url, max: 1 });
}, 60_000);

afterAll(async () => {
    for (const a of apps) await a.close();
    await sql?.close();
    await pg?.stop();
    fake.stop();
    rmSync(dist, { recursive: true, force: true });
}, 30_000);

const skip = () => !pg;

describe("claves y configuración", () => {
    test("forma, hash y pista de una clave", () => {
        const k = newKey();
        expect(k).toMatch(/^tibk_[A-Za-z0-9_-]{43}$/);
        expect(newKey()).not.toBe(k);
        expect(hashKey(k)).toMatch(/^[0-9a-f]{64}$/);
        expect(keyHint(k)).toBe(`${k.slice(0, 9)}…${k.slice(-4)}`);
        expect(bearerKey(`Bearer ${k}`)).toBe(k);
        expect(bearerKey(`bearer ${k}`)).toBe(k);
        expect(bearerKey(k)).toBeNull();
        expect(bearerKey("Bearer tibk_corta")).toBeNull();
        expect(bearerKey(null)).toBeNull();
    });

    test("ADMIN_DISCORD_IDS solo admite ids de Discord", () => {
        expect([...parseAdmins(" 123456789012345678 , 876543210987654321")]).toEqual([ADMIN, OTHER]);
        expect(parseAdmins(undefined).size).toBe(0);
        expect(() => parseAdmins("123, abc")).toThrow();
    });

    test("el HTML del panel escapa lo que pinta", () => {
        expect(esc(`<script>"x"&'y'`)).toBe("&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;");
    });
});

describe("panel /admin: acceso", () => {
    test("sin sesión, con otra cuenta, sesión rechazada o LoginServer caído -> la 404 de la web", async () => {
        if (skip()) return;
        const a = tbcApp();
        for (const kind of [null, "ok2", "otro", "error"]) {
            const r = await adminGet(a, "/admin", kind);
            expect(r.status).toBe(404);
            expect(await r.text()).toContain("pagina-404");
            expect(r.headers.get("x-robots-tag")).toContain("noindex");
        }
        for (const p of ["/admin/", "/admin/index.html", "/%61dmin/", "/admin%2Findex.html", "//admin/", "/x/%2e%2e/admin/", "/./admin/index.html"]) {
            const r = await adminGet(a, p, "ok2");
            expect([p, r.status]).toEqual([p, 404]);
        }
        expect((await adminPost(a, "/admin/servicios", { id: "x1", name: "x" }, { kind: "ok2" })).status).toBe(404);
    });

    test("el administrador entra; el contenido va dentro de la página de la web y no se cachea", async () => {
        if (skip()) return;
        const r = await adminGet(tbcApp(), "/admin");
        expect(r.status).toBe(200);
        expect(r.headers.get("cache-control")).toBe("private, no-store");
        const csp = r.headers.get("content-security-policy")!;
        expect(csp).toContain("form-action 'self'");
        expect(csp).toContain("frame-ancestors 'none'");
        const body = await r.text();
        expect(body).toContain("cabecera-web");
        expect(body).toContain("<title>Resumen · Administración: The Indie Brand</title>");
        expect(body).toContain("Ether");
        expect(body).not.toContain(ADMIN_SLOT);
    });

    test("POST sin Origin, de otro origen o cross-site -> 403 y no se crea nada", async () => {
        if (skip()) return;
        const a = tbcApp();
        expect((await adminPost(a, "/admin/servicios", { id: "csrf-1", name: "x" }, { origin: null })).status).toBe(403);
        expect((await adminPost(a, "/admin/servicios", { id: "csrf-1", name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
        const cross = await a.fetch(
            new Request(`${ORIGIN}/admin/servicios`, {
                method: "POST",
                headers: {
                    cookie: `session=${tokenFor("ok")}`,
                    origin: ORIGIN,
                    "sec-fetch-site": "cross-site",
                    "content-type": "application/x-www-form-urlencoded",
                },
                body: "id=csrf-1&name=x",
            }),
        );
        expect(cross.status).toBe(403);
        expect((await sql`select count(*)::int as n from services where id = 'csrf-1'`)[0].n).toBe(0);
    });
});

describe("panel /admin: servicios y claves", () => {
    test("crear, validar, editar, desactivar y revocar", async () => {
        if (skip()) return;
        const a = tbcApp();
        expect((await adminPost(a, "/admin/servicios", { id: "Mal Id", name: "x", max_credit: "0" })).status).toBe(400);
        expect((await adminPost(a, "/admin/servicios", { id: "panel-a", name: "", max_credit: "0" })).status).toBe(400);
        expect((await adminPost(a, "/admin/servicios", { id: "panel-a", name: "A", max_charge: "0", max_credit: "0" })).status).toBe(400);

        const ok = await adminPost(a, "/admin/servicios", { id: "panel-a", name: "Panel A", can_read: "1", max_credit: "0" });
        expect(ok.status).toBe(303);
        expect(ok.headers.get("location")).toBe("/admin/servicios/panel-a?ok=creado");
        const dup = await adminPost(a, "/admin/servicios", { id: "panel-a", name: "Otro", max_credit: "0" });
        expect(dup.status).toBe(400);
        expect(await dup.text()).toContain("Ya existe");

        const [row] = await sql`select * from services where id = 'panel-a'`;
        expect(row.created_by).toBe(ADMIN);
        expect(row.can_read).toBe(true);
        expect(row.can_charge).toBe(false);

        expect((await adminPost(a, "/admin/servicios/panel-a", { name: "Panel A2", can_charge: "1", max_charge: "500", max_credit: "10" })).status).toBe(303);
        const [edited] = await sql`select * from services where id = 'panel-a'`;
        expect([edited.name, edited.can_read, edited.can_charge, Number(edited.max_charge), Number(edited.max_credit)]).toEqual(["Panel A2", false, true, 500, 10]);

        const r = await adminPost(a, "/admin/servicios/panel-a/claves", {});
        const key = /tibk_[A-Za-z0-9_-]{43}/.exec(await r.text())![0];
        const [k] = await sql`select * from service_keys where service_id = 'panel-a'`;
        expect(k.key_hash).toBe(hashKey(key));
        expect(JSON.stringify(k)).not.toContain(key);
        const page = await (await adminGet(a, "/admin/servicios/panel-a")).text();
        expect(page).not.toContain(key);
        expect(page).toContain(keyHint(key));

        expect((await adminPost(a, "/admin/servicios/panel-a/estado", { disabled: "1" })).status).toBe(400);
        expect((await adminPost(a, "/admin/servicios/panel-a/estado", { disabled: "1", confirm: "1" })).status).toBe(303);
        expect((await sql`select disabled_at from services where id = 'panel-a'`)[0].disabled_at).not.toBeNull();

        expect((await adminPost(a, `/admin/claves/${k.id}/revocar`, {})).status).toBe(400);
        expect((await adminPost(a, `/admin/claves/${k.id}/revocar`, { confirm: "1" })).status).toBe(303);
        const [rev] = await sql`select revoked_at, revoked_by from service_keys where id = ${k.id}`;
        expect(rev.revoked_at).not.toBeNull();
        expect(rev.revoked_by).toBe(ADMIN);
    });

    test("un nombre con HTML sale escapado", async () => {
        if (skip()) return;
        const a = tbcApp();
        await adminPost(a, "/admin/servicios", { id: "xss", name: `<img src=x onerror=alert(1)>`, max_credit: "0" });
        const html = await (await adminGet(a, "/admin")).text();
        expect(html).not.toContain("<img src=x");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    });
});

describe("API para servicios", () => {
    test("sin clave, con una inventada o con forma rara -> 401", async () => {
        if (skip()) return;
        const a = tbcApp();
        const u = `/api/tbc/users/${uid(1)}`;
        expect((await api(a, u)).status).toBe(401);
        expect((await api(a, u, { key: newKey() })).status).toBe(401);
        const r = await a.fetch(new Request(`${ORIGIN}${u}`, { headers: { authorization: "Bearer nada" } }));
        expect(r.status).toBe(401);
        expect(r.headers.get("www-authenticate")).toContain("Bearer");
    });

    test("leer, abonar, cobrar y repetir sin duplicar", async () => {
        if (skip()) return;
        const a = tbcApp();
        const key = await serviceWithKey(a, "tienda", { read: true, charge: true, credit: true, maxCredit: "1000" });
        const u = uid(2);

        expect(await (await api(a, `/api/tbc/users/${u}`, { key })).json()).toEqual({ id: u, balance: 0 });
        const poor = await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 5, reason: "compra", reference: "p-0" } });
        expect(poor.status).toBe(402);
        expect(await poor.json()).toEqual({ error: "saldo insuficiente", balance: 0 });

        const c = await api(a, `/api/tbc/users/${u}/credit`, { key, body: { amount: 300, reason: "regalo", reference: "r-1" } });
        expect(c.status).toBe(200);
        expect(await c.json()).toEqual({ id: u, balance: 300, applied: true });

        const ch = await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 120, reason: "suscripción", reference: "p-1" } });
        expect(await ch.json()).toEqual({ id: u, balance: 180, applied: true });

        const again = await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 120, reason: "suscripción", reference: "p-1" } });
        expect(await again.json()).toEqual({ id: u, balance: 180, applied: false });

        const conflict = await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 1, reason: "suscripción", reference: "p-1" } });
        expect(conflict.status).toBe(409);

        const tooMuch = await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 181, reason: "compra", reference: "p-2" } });
        expect(tooMuch.status).toBe(402);
        expect((await tooMuch.json()).balance).toBe(180);

        const rows = await sql`select delta, reference, actor from tbc_transactions where discord_id = ${u} order by id`;
        expect(rows.map((r: any) => [Number(r.delta), r.reference, r.actor])).toEqual([
            [300, "svc:tienda:r-1", "svc:tienda"],
            [-120, "svc:tienda:p-1", "svc:tienda"],
        ]);
    });

    test("dos servicios pueden usar la misma referencia sin chocar", async () => {
        if (skip()) return;
        const a = tbcApp();
        const k1 = await serviceWithKey(a, "svc-uno", { credit: true, maxCredit: "50" });
        const k2 = await serviceWithKey(a, "svc-dos", { credit: true, maxCredit: "50" });
        const u = uid(3);
        const body = { amount: 10, reason: "premio", reference: "evento-7" };
        expect((await (await api(a, `/api/tbc/users/${u}/credit`, { key: k1, body })).json()).applied).toBe(true);
        expect(await (await api(a, `/api/tbc/users/${u}/credit`, { key: k2, body })).json()).toEqual({ id: u, balance: 20, applied: true });
    });

    test("permisos, topes y validación", async () => {
        if (skip()) return;
        const a = tbcApp();
        const readOnly = await serviceWithKey(a, "solo-leer", { read: true });
        const charger = await serviceWithKey(a, "cobrador", { charge: true, maxCharge: "100" });
        const giver = await serviceWithKey(a, "regalos", { credit: true, maxCredit: "50" });
        const u = uid(4);
        const mv = (amount: unknown, reference = "x-1", reason: unknown = "motivo") => ({ amount, reason, reference });

        expect((await api(a, `/api/tbc/users/${u}/charge`, { key: readOnly, body: mv(1) })).status).toBe(403);
        expect((await api(a, `/api/tbc/users/${u}/credit`, { key: charger, body: mv(1) })).status).toBe(403);
        expect((await api(a, `/api/tbc/users/${u}`, { key: charger })).status).toBe(403);

        expect((await api(a, `/api/tbc/users/${u}/credit`, { key: giver, body: mv(51) })).status).toBe(422);
        expect((await api(a, `/api/tbc/users/${u}/charge`, { key: charger, body: mv(101) })).status).toBe(422);

        for (const bad of [mv(0), mv(-5), mv(1.5), mv("10"), mv(10, ""), mv(10, "con espacios"), mv(10, "a".repeat(81)), mv(10, "x-1", ""), mv(10, "x-1", 5)]) {
            expect((await api(a, `/api/tbc/users/${u}/credit`, { key: giver, body: bad })).status).toBe(400);
        }
        expect((await api(a, `/api/tbc/users/no-es-un-id/credit`, { key: giver, body: mv(1) })).status).toBe(400);
        const notJson = await a.fetch(
            new Request(`${ORIGIN}/api/tbc/users/${u}/credit`, {
                method: "POST",
                headers: { authorization: `Bearer ${giver}`, "content-type": "text/plain" },
                body: "{}",
            }),
        );
        expect(notJson.status).toBe(400);
        expect((await api(a, `/api/tbc/users/${u}/credit`, { key: giver, method: "GET" })).status).toBe(405);
        expect((await sql`select count(*)::int as n from tbc_transactions where discord_id = ${u}`)[0].n).toBe(0);
    });

    test("servicio desactivado -> 403; clave revocada -> 401, al momento", async () => {
        if (skip()) return;
        const a = tbcApp();
        const key = await serviceWithKey(a, "temporal", { read: true });
        const u = `/api/tbc/users/${uid(5)}`;
        expect((await api(a, u, { key })).status).toBe(200);
        await adminPost(a, "/admin/servicios/temporal/estado", { disabled: "1", confirm: "1" });
        expect((await api(a, u, { key })).status).toBe(403);
        await adminPost(a, "/admin/servicios/temporal/estado", { disabled: "0", confirm: "1" });
        expect((await api(a, u, { key })).status).toBe(200);
        const [k] = await sql`select id from service_keys where service_id = 'temporal'`;
        await adminPost(a, `/admin/claves/${k.id}/revocar`, { confirm: "1" });
        expect((await api(a, u, { key })).status).toBe(401);
    });

    test("cobros simultáneos no dejan el saldo en negativo", async () => {
        if (skip()) return;
        const a = tbcApp();
        const key = await serviceWithKey(a, "carrera", { charge: true, credit: true, maxCredit: "100" });
        const u = uid(6);
        await api(a, `/api/tbc/users/${u}/credit`, { key, body: { amount: 10, reason: "saldo", reference: "s" } });
        const results = await Promise.all(
            Array.from({ length: 15 }, (_, i) => api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 1, reason: "c", reference: `c-${i}` } })),
        );
        expect(results.filter((r) => r.status === 200).length).toBe(10);
        expect(results.filter((r) => r.status === 402).length).toBe(5);
        expect(Number((await sql`select tbc from users where discord_id = ${u}`)[0].tbc)).toBe(0);
    });
});

describe("ajustes desde el panel", () => {
    test("ajuste con motivo, quién lo hizo y sin repetir con doble envío", async () => {
        if (skip()) return;
        const a = tbcApp();
        const u = uid(7);
        const nonce = crypto.randomUUID();
        const page = await adminGet(a, `/admin/usuarios/${u}`);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("Aún no existe");

        expect((await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta: "500", reason: "bienvenida", nonce })).status).toBe(400);
        const r1 = await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta: "500", reason: "bienvenida", nonce, confirm: "1" });
        expect(r1.headers.get("location")).toBe(`/admin/usuarios/${u}?ok=ajustado`);
        const r2 = await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta: "500", reason: "bienvenida", nonce, confirm: "1" });
        expect(r2.headers.get("location")).toBe(`/admin/usuarios/${u}?ok=repetido`);

        const tooMuch = await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta: "-501", reason: "corrección", nonce: crypto.randomUUID(), confirm: "1" });
        expect(tooMuch.status).toBe(400);
        expect(await tooMuch.text()).toContain("No hay saldo suficiente");
        for (const delta of ["0", "abc", "1.5", "9999999999"]) {
            expect((await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta, reason: "x", nonce: crypto.randomUUID(), confirm: "1" })).status).toBe(400);
        }

        const rows = await sql`select delta, reason, actor, reference from tbc_transactions where discord_id = ${u}`;
        expect(rows.length).toBe(1);
        expect([Number(rows[0].delta), rows[0].reason, rows[0].actor, rows[0].reference]).toEqual([500, "bienvenida", `admin:${ADMIN}`, `admin:${nonce}`]);
        expect(await (await adminGet(a, `/admin/usuarios/${u}`)).text()).toContain("500 TBC");
    });

    test("buscar usuario redirige a su página", async () => {
        if (skip()) return;
        const a = tbcApp();
        const r = await adminGet(a, `/admin/usuarios?id=${uid(8)}`);
        expect(r.status).toBe(303);
        expect(r.headers.get("location")).toBe(`/admin/usuarios/${uid(8)}`);
        expect((await adminGet(a, "/admin/usuarios?id=abc")).status).toBe(400);
    });
});

describe("/api/tbc/me", () => {
    test("sin sesión 401; con sesión, saldo y movimientos sin datos internos", async () => {
        if (skip()) return;
        const a = tbcApp();
        expect((await adminGet(a, "/api/tbc/me", null)).status).toBe(401);
        const key = await serviceWithKey(a, "propio", { credit: true, maxCredit: "100" });
        await api(a, `/api/tbc/users/${OTHER}/credit`, { key, body: { amount: 40, reason: "premio", reference: "me-1" } });
        await adminPost(a, `/admin/usuarios/${OTHER}/ajuste`, { delta: "2", reason: "compensación", nonce: crypto.randomUUID(), confirm: "1" });
        const r = await adminGet(a, "/api/tbc/me", "ok2");
        expect(r.status).toBe(200);
        const body = await r.json();
        expect(body.balance).toBe(42);
        expect(body.movements.map((m: any) => [m.delta, m.reason, m.by])).toEqual([
            [2, "compensación", "ajuste"],
            [40, "premio", "propio"],
        ]);
        expect(JSON.stringify(body)).not.toContain(ADMIN);
        expect(JSON.stringify(body)).not.toContain("me-1");
    });
});

describe("sin configurar", () => {
    test("sin base de datos o sin administradores, /admin es una 404; sin base de datos, la API da 503", async () => {
        const base: Config = { ...loadConfig({}), distDir: dist, loginUrl: fake.url, databaseUrl: undefined, admins: new Set([ADMIN]) };
        const noDb = createApp(base);
        const noAdmins = createApp({ ...base, databaseUrl: "postgres://x@127.0.0.1:1/x", admins: new Set() });
        for (const web of [noDb, noAdmins]) {
            const r = await web.fetch(new Request(`${ORIGIN}/admin`, { headers: { cookie: `session=${tokenFor("ok")}` } }));
            expect(r.status).toBe(404);
            expect(r.headers.get("x-robots-tag")).toBe("noindex");
        }
        expect((await noDb.fetch(new Request(`${ORIGIN}/api/tbc/me`))).status).toBe(503);
    });
});

// the GRANTs from src/server/README.md, tested for real
describe("permisos de PostgreSQL para la API y el panel", () => {
    const suffix = `${process.pid}`;
    const webRole = `tib_web_p${suffix}`;
    const password = crypto.randomUUID();
    const urlAs = (role: string) => {
        const u = new URL(pg!.url);
        u.username = role;
        u.password = password;
        return u.toString();
    };
    let webSql: SQL;

    beforeAll(async () => {
        if (!pg) return;
        await sql.unsafe(`
            create role ${webRole} login password '${password}';
            grant usage on schema public to ${webRole};
            grant select, insert (discord_id), update (tbc, updated_at, last_seen_at) on users to ${webRole};
            grant select, insert on tbc_transactions to ${webRole};
            grant usage on sequence tbc_transactions_id_seq to ${webRole};
            grant select, insert, update (to_recover, recovered) on purchases to ${webRole};
            grant select, insert, update (disabled_at) on discounts to ${webRole};
            grant select, insert, update (reference, reserved_until) on discount_uses to ${webRole};
            grant select, insert (discord_id), update (xp, updated_at) on community to ${webRole};
            grant select, insert on xp_events to ${webRole};
            grant usage on sequence xp_events_id_seq to ${webRole};
            grant select, insert, update (claimed_by, claimed_at, subscription_id, revoked_at) on gifts to ${webRole};
            grant select, insert on services to ${webRole};
            grant update (name, can_read, can_charge, can_credit, max_charge, max_credit, can_xp, max_xp, disabled_at) on services to ${webRole};
            grant select, insert on plans to ${webRole};
            grant update (name, description, price, disabled_at) on plans to ${webRole};
            grant select, insert on subscriptions to ${webRole};
            grant update (status, periods, period_end, cancelled_at, ended_at) on subscriptions to ${webRole};
            grant usage on sequence subscriptions_id_seq to ${webRole};
            grant select, insert on service_keys to ${webRole};
            grant update (last_used_at, revoked_at, revoked_by) on service_keys to ${webRole};
            grant usage on sequence service_keys_id_seq to ${webRole};
        `);
        webSql = new SQL({ url: urlAs(webRole), max: 1 });
    });

    afterAll(async () => {
        if (!pg) return;
        await webSql?.close();
        const mine = byUrl.get(urlAs(webRole));
        if (mine) {
            byUrl.delete(urlAs(webRole));
            apps.splice(apps.indexOf(mine), 1);
            await mine.close();
        }
        await sql.unsafe(`drop owned by ${webRole}; drop role ${webRole};`);
    });

    const denied = (q: Promise<unknown>) => expect(q.then(() => "ok")).rejects.toThrow(/permission denied|permiso denegado|must be owner|debe ser/i);

    test("con el rol tib_web funciona todo: panel, claves, abonos, cobros y ajustes", async () => {
        if (skip()) return;
        const a = tbcApp(urlAs(webRole));
        const key = await serviceWithKey(a, "con-rol", { read: true, charge: true, credit: true, maxCredit: "100" });
        const u = uid(20);
        expect((await api(a, `/api/tbc/users/${u}/credit`, { key, body: { amount: 60, reason: "r", reference: "1" } })).status).toBe(200);
        expect((await api(a, `/api/tbc/users/${u}/charge`, { key, body: { amount: 10, reason: "c", reference: "2" } })).status).toBe(200);
        expect(await (await api(a, `/api/tbc/users/${u}`, { key })).json()).toEqual({ id: u, balance: 50 });
        expect((await adminPost(a, `/admin/usuarios/${u}/ajuste`, { delta: "-5", reason: "c", nonce: crypto.randomUUID(), confirm: "1" })).status).toBe(303);
        expect((await adminPost(a, "/admin/servicios/con-rol/planes", { id: "con-rol", name: "Plan", description: "", price: "10" })).status).toBe(303);
        expect((await adminPost(a, "/admin/planes/con-rol", { name: "Plan", description: "x", price: "10" })).status).toBe(303);
        expect((await adminPost(a, "/admin/servicios/con-rol", { name: "Con rol", can_read: "1", can_charge: "1", can_credit: "1", can_xp: "1", max_credit: "100", max_xp: "50" })).status).toBe(303);
        expect((await api(a, `/api/tbc/users/${u}/xp`, { key, body: { amount: 5, reason: "x", reference: "3" } })).status).toBe(200);
        expect((await adminPost(a, `/admin/usuarios/${u}/xp`, { delta: "-5", reason: "c", nonce: crypto.randomUUID(), confirm: "1" })).status).toBe(303);
        expect((await adminPost(a, "/admin/descuentos", { code: "conrol", percent: "50", target: "all", months: "1" })).status).toBe(303);
        for (const p of ["/admin/regalos", "/admin/descuentos", "/admin/descuentos/CONROL"]) expect((await adminGet(a, p)).status).toBe(200);
        expect((await adminPost(a, "/admin/descuentos/CONROL/estado", { disabled: "1", confirm: "1" })).status).toBe(303);
        const [toOpen, toRevoke] = [newGiftCode(), newGiftCode()];
        for (const code of [toOpen, toRevoke]) {
            expect((await adminPost(a, "/admin/regalos", { code, plan: "con-rol", how: "first", duration: "forever" })).status).toBe(303);
        }
        expect((await adminPost(a, `/admin/regalos/${toRevoke}/anular`, { confirm: "1" })).status).toBe(303);
        const own = createDb(urlAs(webRole));
        try {
            await own.discounts.setDisabled("CONROL", false);
            const buyer = uid(21);
            await own.upsertUser(buyer);
            await own.discounts.reserve("CONROL", buyer, "t", new Date(Date.now() + 60_000));
            await own.discounts.attach("CONROL", buyer, "t", "cs_test_rol");
            await own.recordPurchase({ sessionId: "cs_test_rol", paymentIntent: "pi_rol", discordId: buyer, cents: 250, tbc: 525, discount: "CONROL" });
            await own.gifts.claim(toOpen, buyer);
            await own.subscriptions.subscribe(u, "con-rol", 10, new Date("2027-01-10"));
            await own.subscriptions.renewDue(new Date("2027-02-11"));
            const [s] = await own.subscriptions.ofUser(u);
            expect(s!.periods).toBe(2);
            await own.subscriptions.cancel(u, s!.id, new Date("2027-02-12"));
            await own.subscriptions.resume(u, s!.id, new Date("2027-02-12"));
            await own.subscriptions.endNow(s!.id);
        } finally {
            await own.close();
        }
        expect((await adminPost(a, "/admin/servicios/con-rol", { name: "Con rol", can_read: "1", max_credit: "1" })).status).toBe(303);
        expect((await adminPost(a, "/admin/servicios/con-rol/estado", { disabled: "1", confirm: "1" })).status).toBe(303);
        const [k] = await sql`select id from service_keys where service_id = 'con-rol'`;
        expect((await adminPost(a, `/admin/claves/${k.id}/revocar`, { confirm: "1" })).status).toBe(303);
        expect((await adminGet(a, "/admin")).status).toBe(200);
        expect((await adminGet(a, `/admin/usuarios/${u}`)).status).toBe(200);
    });

    test("tib_web no borra servicios, claves ni movimientos, ni reescribe una clave", async () => {
        if (skip()) return;
        await denied(webSql`delete from services`);
        await denied(webSql`delete from subscriptions`);
        await denied(webSql`delete from gifts`);
        await denied(webSql`update gifts set recipient = null`);
        await denied(webSql`update discounts set percent = 90`);
        await denied(webSql`update xp_events set delta = 1`);
        await denied(webSql`update subscriptions set price = 1`);
        await denied(webSql`delete from service_keys`);
        await denied(webSql`update service_keys set key_hash = repeat('0', 64)`);
        await denied(webSql`update services set created_by = '1'`);
        await denied(webSql`delete from tbc_transactions`);
        await denied(webSql`update tbc_transactions set delta = 1`);
    });
});
