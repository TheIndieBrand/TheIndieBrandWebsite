/**
 * /api/me contra el LoginServer falso y un PostgreSQL desechable.
 * Si no hay forma de levantar PostgreSQL (ni initdb ni docker con la imagen
 * postgres ya descargada, ni TEST_DATABASE_URL), las pruebas de base de datos
 * se saltan con aviso.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../server/app.ts";
import { sessionToken } from "../server/auth.ts";
import { loadConfig, type Config } from "../server/config.ts";
import { createDb } from "../server/db/index.ts";
import { runMigrations } from "../scripts/migrate.ts";
import { AVATARS, startFakeLogin, tokenFor, USERS, type FakeLogin } from "./helpers/fake-login.ts";
import { startPostgres, type TestPostgres } from "./helpers/postgres.ts";

let fake: FakeLogin;
let pg: TestPostgres | null = null;
let sql: SQL;
const distRoot = mkdtempSync(path.join(tmpdir(), "tib-dist-"));
mkdirSync(distRoot, { recursive: true });
writeFileSync(path.join(distRoot, "404.html"), "404");

const apps: ReturnType<typeof createApp>[] = [];
function app(overrides: Partial<Config> = {}) {
    const a = createApp({
        ...loadConfig({}),
        distDir: distRoot,
        loginUrl: fake.url,
        databaseUrl: pg?.url,
        loginTimeoutMs: 500, // en producción son 3 s; aquí se acorta para no alargar las pruebas
        ...overrides,
    });
    apps.push(a);
    return a;
}

const me = (a: ReturnType<typeof createApp>, cookie?: string, extra: Record<string, string> = {}) =>
    a.fetch(new Request("http://localhost/api/me", { headers: { ...(cookie ? { cookie } : {}), ...extra } }));

beforeAll(async () => {
    fake = startFakeLogin();
    pg = await startPostgres();
    if (!pg) {
        console.warn("AVISO: sin PostgreSQL de pruebas; se saltan las pruebas de base de datos.");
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
    rmSync(distRoot, { recursive: true, force: true });
}, 30_000);

beforeEach(() => {
    fake.requests.length = 0;
});

function expectApiHeaders(r: Response) {
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("x-robots-tag")).toBe("noindex");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
}

describe("cookie de sesión", () => {
    test("acepta solo JWT con forma válida", () => {
        const t = tokenFor("ok");
        expect(sessionToken(`a=b; session=${t}; c=d`)).toBe(t);
        expect(sessionToken(null)).toBeNull();
        expect(sessionToken("session=")).toBeNull();
        expect(sessionToken("session=abc")).toBeNull();
        expect(sessionToken("session=a.b.c.d")).toBeNull();
        expect(sessionToken("session=a.b.c\r\nX: y")).toBeNull();
        expect(sessionToken(`session=${"a".repeat(3000)}.${"b".repeat(1500)}.c`)).toBeNull();
        expect(sessionToken("xsession=a.b.c")).toBeNull();
    });
});

describe("/api/me sin base de datos", () => {
    test("sin cookie -> 401 sin llamar al LoginServer", async () => {
        const r = await me(app({ databaseUrl: undefined }));
        expect(r.status).toBe(401);
        expect(await r.json()).toEqual({ error: "no autenticado" });
        expectApiHeaders(r);
        expect(fake.requests.length).toBe(0);
    });

    test("cookie con forma inválida -> 401 sin llamar al LoginServer", async () => {
        const r = await me(app(), "session=no-es-un-jwt");
        expect(r.status).toBe(401);
        expect(fake.requests.length).toBe(0);
    });

    test("LoginServer responde 401 -> 401", async () => {
        const r = await me(app(), `session=${tokenFor("otro")}`);
        expect(r.status).toBe(401);
        expect(await r.json()).toEqual({ error: "no autenticado" });
        expectApiHeaders(r);
    });

    test("LoginServer responde 500 -> 502", async () => {
        const r = await me(app(), `session=${tokenFor("error")}`);
        expect(r.status).toBe(502);
        expect(await r.json()).toEqual({ error: "servicio de inicio de sesión no disponible" });
        expectApiHeaders(r);
    });

    test("LoginServer redirige -> 502 (no se sigue la redirección)", async () => {
        const r = await me(app(), `session=${tokenFor("redirect")}`);
        expect(r.status).toBe(502);
    });

    test("LoginServer lento -> 502 al vencer el timeout", async () => {
        const t0 = performance.now();
        const r = await me(app(), `session=${tokenFor("slow")}`);
        const ms = performance.now() - t0;
        expect(r.status).toBe(502);
        expect(ms).toBeLessThan(2000);
    });

    test("LoginServer caído -> 502", async () => {
        const r = await me(app({ loginUrl: "http://127.0.0.1:1" }), `session=${tokenFor("ok")}`);
        expect(r.status).toBe(502);
    });

    test("id que no es snowflake o avatar extraño -> 502", async () => {
        expect((await me(app(), `session=${tokenFor("badid")}`)).status).toBe(502);
        expect((await me(app(), `session=${tokenFor("badavatar")}`)).status).toBe(502);
    });

    test("solo se reenvía la cookie session", async () => {
        await me(app({ databaseUrl: undefined }), `otra=1; session=${tokenFor("ok")}; tercera=2`, {
            authorization: "Bearer x.y.z",
            "x-forwarded-for": "1.2.3.4",
            "user-agent": "navegador",
        });
        expect(fake.requests.length).toBe(1);
        const h = fake.requests[0]!.headers;
        expect(h.get("cookie")).toBe(`session=${tokenFor("ok")}`);
        expect(h.get("authorization")).toBeNull();
        expect(h.get("x-forwarded-for")).toBeNull();
        expect(h.get("user-agent")).not.toBe("navegador");
    });

    test("sesión válida sin DATABASE_URL -> 503", async () => {
        const r = await me(app({ databaseUrl: undefined }), `session=${tokenFor("ok")}`);
        expect(r.status).toBe(503);
        expect(await r.json()).toEqual({ error: "base de datos no disponible" });
        expectApiHeaders(r);
    });

    test("base de datos caída -> 503 sin colgarse", async () => {
        const t0 = performance.now();
        const r = await me(app({ databaseUrl: "postgres://nadie@127.0.0.1:1/nada" }), `session=${tokenFor("ok")}`);
        expect(r.status).toBe(503);
        expect(performance.now() - t0).toBeLessThan(6000);
    }, 10_000);

    test("avatares fuera de https://cdn.discordapp.com/ (userinfo, sufijo, puerto, http, javascript:) -> 502", async () => {
        for (const kind of Object.keys(AVATARS)) {
            expect((await me(app({ databaseUrl: undefined }), `session=${tokenFor(kind)}`)).status).toBe(502);
        }
    });

    test("cuerpo sin fin troceado sin Content-Length -> 502 en cuanto pasa de 16 KB, sin esperar al timeout", async () => {
        const t0 = performance.now();
        const r = await me(app({ databaseUrl: undefined }), `session=${tokenFor("grande")}`);
        expect(r.status).toBe(502);
        expect(performance.now() - t0).toBeLessThan(250); // loginTimeoutMs es 500
    });

    test("peticiones simultáneas con la misma cookie comparten una consulta al LoginServer", async () => {
        const a = app({ databaseUrl: undefined });
        const rs = await Promise.all(Array.from({ length: 8 }, () => me(a, `session=${tokenFor("pausa")}`)));
        expect(rs.every((r) => r.status === 503)).toBe(true); // identidad válida, sin base de datos
        expect(fake.requests.length).toBe(1);
    });

    test("límite de consultas simultáneas al LoginServer: por encima, 503 inmediato", async () => {
        const a = app({ databaseUrl: undefined, loginMaxInFlight: 2 });
        const t0 = performance.now();
        const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => me(a, `session=${tokenFor(`pausa-${i}`)}`)));
        const statuses = rs.map((r) => r.status).sort();
        expect(statuses).toEqual([401, 401, 503, 503, 503, 503]);
        expect(fake.requests.length).toBe(2);
        const busy = rs.find((r) => r.status === 503)!;
        expect(busy.headers.get("retry-after")).toBe("2");
        expectApiHeaders(busy);
        expect(performance.now() - t0).toBeLessThan(1500);
        // Terminadas las anteriores, vuelve a aceptar.
        expect((await me(a, `session=${tokenFor("pausa-nueva")}`)).status).toBe(401);
    });

    test("un token rechazado no se vuelve a consultar durante unos segundos", async () => {
        const a = app({ databaseUrl: undefined });
        expect((await me(a, `session=${tokenFor("rechazado")}`)).status).toBe(401);
        expect((await me(a, `session=${tokenFor("rechazado")}`)).status).toBe(401);
        expect(fake.requests.length).toBe(1);
        expect(a.cacheSize()).toBe(0);
    });

    test("/logout olvida la identidad cacheada de esa cookie", async () => {
        const a = app({ databaseUrl: undefined });
        const cookie = `session=${tokenFor("ok")}`;
        expect((await me(a, cookie)).status).toBe(503); // sesión válida (sin base de datos)
        fake.revoke(tokenFor("ok"));
        try {
            const salir = await a.fetch(new Request("http://localhost/logout", { headers: { cookie } }));
            expect(salir.status).toBe(302);
            expect(salir.headers.get("cache-control")).toBe("no-store");
            expect((await me(a, cookie)).status).toBe(401);
        } finally {
            // El LoginServer falso es compartido: el resto de pruebas usa este token.
            fake.unrevoke(tokenFor("ok"));
        }
    });

    test("caché de /me: una sola llamada al LoginServer en el TTL", async () => {
        const a = app({ databaseUrl: undefined });
        await me(a, `session=${tokenFor("ok")}`);
        await me(a, `session=${tokenFor("ok")}`);
        expect(fake.requests.length).toBe(1);
        expect(a.cacheSize()).toBe(1);
        // Un 401 no se cachea.
        await me(a, `session=${tokenFor("otro")}`);
        expect(a.cacheSize()).toBe(1);
    });
});

describe("/api/me con PostgreSQL", () => {
    const skip = () => !pg;

    test("avatar con comillas o espacios sale normalizado (codificado)", async () => {
        if (skip()) return;
        const r = await me(app(), `session=${tokenFor("avatar-raro")}`);
        expect(r.status).toBe(200);
        expect((await r.json()).avatarUrl).toBe("https://cdn.discordapp.com/avatars/1/a%20b%22c.png");
    });

    test("sesión válida -> 200 con el contrato exacto", async () => {
        if (skip()) return;
        const r = await me(app(), `session=${tokenFor("ok")}`);
        expect(r.status).toBe(200);
        expectApiHeaders(r);
        const body = await r.json();
        expect(Object.keys(body).sort()).toEqual(["avatarUrl", "createdAt", "id", "name", "tbc"]);
        expect(body.id).toBe(USERS.ok.id);
        expect(body.name).toBe(USERS.ok.name);
        expect(body.avatarUrl).toBe(USERS.ok.avatar_url);
        expect(body.tbc).toBe(0);
        expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    });

    test("avatar null se devuelve como null", async () => {
        if (skip()) return;
        const r = await me(app(), `session=${tokenFor("noavatar")}`);
        expect(r.status).toBe(200);
        expect((await r.json()).avatarUrl).toBeNull();
    });

    test("upsert idempotente: misma fila, sin reescribir last_seen_at dentro de la hora", async () => {
        if (skip()) return;
        const db = createDb(pg!.url);
        try {
            const id = "333333333333333333";
            const a = await db.upsertUser(id);
            const [before] = await sql`select last_seen_at, xmin::text as xmin from users where discord_id = ${id}`;
            const b = await db.upsertUser(id);
            const [after] = await sql`select last_seen_at, xmin::text as xmin from users where discord_id = ${id}`;
            expect(b.createdAt.toISOString()).toBe(a.createdAt.toISOString());
            expect(b.tbc).toBe(a.tbc);
            expect(after.last_seen_at.toISOString()).toBe(before.last_seen_at.toISOString());
            expect(after.xmin).toBe(before.xmin); // no hubo escritura
            const [{ n }] = await sql`select count(*)::int as n from users where discord_id = ${id}`;
            expect(n).toBe(1);

            // Pasada la hora, sí se actualiza last_seen_at (y nada más).
            await sql`update users set last_seen_at = now() - interval '2 hours', tbc = 7 where discord_id = ${id}`;
            const c = await db.upsertUser(id);
            const [later] = await sql`select last_seen_at, updated_at from users where discord_id = ${id}`;
            expect(c.tbc).toBe(7);
            expect(c.createdAt.toISOString()).toBe(a.createdAt.toISOString());
            expect(Date.now() - later.last_seen_at.getTime()).toBeLessThan(60_000);
        } finally {
            await db.close();
        }
    });

    test("altas simultáneas del mismo usuario no fallan", async () => {
        if (skip()) return;
        const db = createDb(pg!.url);
        try {
            const results = await Promise.all(Array.from({ length: 6 }, () => db.upsertUser("444444444444444444")));
            expect(new Set(results.map((r) => r.createdAt.toISOString())).size).toBe(1);
        } finally {
            await db.close();
        }
    });

    test("el saldo de TBC sale de la base de datos", async () => {
        if (skip()) return;
        await sql`update users set tbc = 1500 where discord_id = ${USERS.ok2.id}`; // aún no existe: no hace nada
        const a = app();
        await me(a, `session=${tokenFor("ok2")}`);
        await sql`update users set tbc = 1500 where discord_id = ${USERS.ok2.id}`;
        const r = await me(a, `session=${tokenFor("ok2")}`);
        expect((await r.json()).tbc).toBe(1500);
    });

    test("CHECK: discord_id solo dígitos, 17-20 caracteres", async () => {
        if (skip()) return;
        for (const bad of ["abc", "1234567890123456", "123456789012345678901", "12345678901234567a"]) {
            await expect(sql`insert into users (discord_id) values (${bad})`.then(() => "ok")).rejects.toThrow();
        }
        await sql`insert into users (discord_id) values ('12345678901234567')`;
        await sql`insert into users (discord_id) values ('12345678901234567890')`;
    });

    test("CHECK: tbc no negativo y NOT NULL", async () => {
        if (skip()) return;
        await sql`insert into users (discord_id) values ('55555555555555555')`;
        await expect(sql`update users set tbc = -1 where discord_id = '55555555555555555'`.then(() => "ok")).rejects.toThrow();
        await expect(sql`update users set tbc = null where discord_id = '55555555555555555'`.then(() => "ok")).rejects.toThrow();
    });
});

describe("libro de movimientos de TBC", () => {
    const skipIt = () => !pg;
    const id = (n: number) => `7000000000000000${String(n).padStart(2, "0")}`;
    const balance = async (u: string) => Number((await sql`select tbc from users where discord_id = ${u}`)[0].tbc);
    const rows = async (u: string) => sql`select delta, balance_after, reason, reference from tbc_transactions where discord_id = ${u} order by id`;
    let d: ReturnType<typeof createDb>;
    beforeAll(() => {
        if (pg) d = createDb(pg.url);
    });
    afterAll(async () => {
        await d?.close();
    });

    test("suma y resta dejan un movimiento con el saldo resultante", async () => {
        if (skipIt()) return;
        const u = id(1);
        await d.upsertUser(u);
        expect(await d.applyTbc(u, 100, "recompensa")).toEqual({ balance: 100, applied: true });
        expect(await d.applyTbc(u, -30, "compra")).toEqual({ balance: 70, applied: true });
        expect(await balance(u)).toBe(70);
        const r = await rows(u);
        expect(r.map((x: any) => [Number(x.delta), Number(x.balance_after), x.reason])).toEqual([
            [100, 100, "recompensa"],
            [-30, 70, "compra"],
        ]);
        const [{ updated_at, created_at }] = await sql`select updated_at, created_at from users where discord_id = ${u}`;
        expect(new Date(updated_at).getTime()).toBeGreaterThanOrEqual(new Date(created_at).getTime());
    });

    test("no deja el saldo por debajo de 0 ni escribe nada", async () => {
        if (skipIt()) return;
        const u = id(2);
        await d.upsertUser(u);
        await d.applyTbc(u, 10, "recompensa");
        await expect(d.applyTbc(u, -11, "compra")).rejects.toMatchObject({ code: "insufficient" });
        expect(await balance(u)).toBe(10);
        expect((await rows(u)).length).toBe(1);
    });

    test("rechaza deltas no enteros, cero, motivos y referencias inválidos y usuarios inexistentes", async () => {
        if (skipIt()) return;
        const u = id(3);
        await d.upsertUser(u);
        for (const delta of [0, 1.5, NaN, Number.MAX_SAFE_INTEGER + 2]) {
            await expect(d.applyTbc(u, delta, "x")).rejects.toMatchObject({ code: "invalid" });
        }
        await expect(d.applyTbc(u, 1, "")).rejects.toMatchObject({ code: "invalid" });
        await expect(d.applyTbc(u, 1, "x".repeat(65))).rejects.toMatchObject({ code: "invalid" });
        await expect(d.applyTbc(u, 1, "x", "")).rejects.toMatchObject({ code: "invalid" });
        await expect(d.applyTbc(id(99), 1, "x")).rejects.toMatchObject({ code: "unknown_user" });
        expect(await balance(u)).toBe(0);
    });

    test("la misma referencia solo se aplica una vez por usuario", async () => {
        if (skipIt()) return;
        const a = id(4);
        const b = id(5);
        await d.upsertUser(a);
        await d.upsertUser(b);
        expect(await d.applyTbc(a, 5, "recompensa", "evento-1")).toEqual({ balance: 5, applied: true });
        expect(await d.applyTbc(a, 5, "recompensa", "evento-1")).toEqual({ balance: 5, applied: false });
        expect(await d.applyTbc(b, 5, "recompensa", "evento-1")).toEqual({ balance: 5, applied: true });
        expect((await rows(a)).length).toBe(1);
    });

    test("movimientos simultáneos no pierden saldo", async () => {
        if (skipIt()) return;
        const u = id(6);
        await d.upsertUser(u);
        await Promise.all(Array.from({ length: 20 }, () => d.applyTbc(u, 1, "recompensa")));
        expect(await balance(u)).toBe(20);
        const r = await rows(u);
        expect(r.length).toBe(20);
        expect(r.map((x: any) => Number(x.balance_after))).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });

    test("el libro no se puede modificar ni borrar", async () => {
        if (skipIt()) return;
        const u = id(7);
        await d.upsertUser(u);
        await d.applyTbc(u, 3, "recompensa");
        await expect(sql`update tbc_transactions set delta = 99 where discord_id = ${u}`.then(() => "ok")).rejects.toThrow();
        await expect(sql`delete from tbc_transactions where discord_id = ${u}`.then(() => "ok")).rejects.toThrow();
        expect((await rows(u)).length).toBe(1);
    });

    test("la misma referencia en paralelo se aplica una sola vez", async () => {
        if (skipIt()) return;
        const u = id(9);
        await d.upsertUser(u);
        const results = await Promise.all(Array.from({ length: 10 }, () => d.applyTbc(u, 7, "recompensa", "pedido-42")));
        expect(results.filter((r) => r.applied).length).toBe(1);
        expect(results.every((r) => r.balance === 7)).toBe(true);
        expect(await balance(u)).toBe(7);
        expect((await rows(u)).length).toBe(1);
    });

    test("ni TRUNCATE (tampoco en cascada desde users) ni session_replication_role vacían el libro", async () => {
        if (skipIt()) return;
        const u = id(10);
        await d.upsertUser(u);
        await d.applyTbc(u, 3, "recompensa");
        const total = async () => Number((await sql`select count(*) as n from tbc_transactions`)[0].n);
        const n = await total();
        expect(n).toBeGreaterThan(0);
        await expect(sql`truncate tbc_transactions`.then(() => "ok")).rejects.toThrow(/solo añadir/);
        await expect(sql`truncate users cascade`.then(() => "ok")).rejects.toThrow(/solo añadir/);
        await expect(
            sql.begin(async (tx) => {
                await tx`set local session_replication_role = replica`;
                await tx`delete from tbc_transactions where discord_id = ${u}`;
            }),
        ).rejects.toThrow(/solo añadir/);
        expect(await total()).toBe(n);
    });

    test("no se puede borrar un usuario con movimientos", async () => {
        if (skipIt()) return;
        const u = id(8);
        await d.upsertUser(u);
        await d.applyTbc(u, 3, "recompensa");
        await expect(sql`delete from users where discord_id = ${u}`.then(() => "ok")).rejects.toThrow();
    });
});

/**
 * Los GRANT recomendados en server/README.md («Permisos de PostgreSQL»), probados de verdad:
 * tib_web puede dar de alta usuarios y mover TBC, pero no borrar ni reescribir el libro.
 */
describe("permisos mínimos de PostgreSQL", () => {
    const skipIt = () => !pg;
    const suffix = `${process.pid}`;
    const web = `tib_web_t${suffix}`;
    const password = crypto.randomUUID();
    let webDb: ReturnType<typeof createDb>;
    let webSql: SQL;
    const urlAs = (role: string) => {
        const u = new URL(pg!.url);
        u.username = role;
        u.password = password;
        return u.toString();
    };

    beforeAll(async () => {
        if (!pg) return;
        // Los nombres de rol salen de constantes de la prueba, no de entrada externa.
        await sql.unsafe(`
            create role ${web} login password '${password}';
            grant usage on schema public to ${web};
            grant select, insert (discord_id), update (tbc, updated_at, last_seen_at) on users to ${web};
            grant select, insert on tbc_transactions to ${web};
            grant usage on sequence tbc_transactions_id_seq to ${web};
            grant select, insert, update (to_recover, recovered) on purchases to ${web};
        `);
        webDb = createDb(urlAs(web));
        webSql = new SQL({ url: urlAs(web), max: 1 });
    });

    afterAll(async () => {
        if (!pg) return;
        await webDb?.close();
        await webSql?.close();
        await sql.unsafe(`drop owned by ${web}; drop role ${web};`);
    });

    const denied = (q: Promise<unknown>) => expect(q.then(() => "ok")).rejects.toThrow(/permission denied|permiso denegado|must be owner|superuser|debe ser/i);

    test("alta y last_seen_at sí; nacer con saldo o borrar usuarios no", async () => {
        if (skipIt()) return;
        const u = "910000000000000001";
        const a = await webDb.upsertUser(u);
        expect(a.tbc).toBe(0);
        await sql`update users set last_seen_at = now() - interval '2 hours' where discord_id = ${u}`;
        await webDb.upsertUser(u); // rama ON CONFLICT DO UPDATE
        const [row] = await sql`select last_seen_at from users where discord_id = ${u}`;
        expect(Date.now() - row.last_seen_at.getTime()).toBeLessThan(60_000);

        await denied(webSql`insert into users (discord_id, tbc) values ('910000000000000002', 5)`);
        await denied(webSql`delete from users where discord_id = ${u}`);
        await denied(webSql`truncate users`);
        expect(Number((await sql`select tbc from users where discord_id = ${u}`)[0].tbc)).toBe(0);
    });

    test("applyTbc sí; borrar, vaciar o desactivar el trigger no", async () => {
        if (skipIt()) return;
        const u = "910000000000000003";
        await webDb.upsertUser(u);
        expect(await webDb.applyTbc(u, 50, "recompensa", "r-1")).toEqual({ balance: 50, applied: true });
        expect(await webDb.applyTbc(u, -20, "compra")).toEqual({ balance: 30, applied: true });
        await denied(webSql`delete from tbc_transactions where discord_id = ${u}`);
        await denied(webSql`update tbc_transactions set delta = 1 where discord_id = ${u}`);
        await denied(webSql`truncate tbc_transactions`);
        await denied(webSql`alter table tbc_transactions disable trigger tbc_tx_no_update_delete`);
        await denied(webSql`set session_replication_role = replica`);
        await denied(webSql`delete from users where discord_id = ${u}`);
        expect(Number((await sql`select count(*) as n from tbc_transactions where discord_id = ${u}`)[0].n)).toBe(2);
    });
});
