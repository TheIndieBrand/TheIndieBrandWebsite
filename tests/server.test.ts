import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createApp } from "../server/app.ts";
import { loadConfig, type Config } from "../server/config.ts";
import { cspManifest } from "../server/headers.ts";
import { scriptHashes } from "../scripts/postbuild.ts";

/** dist/ de mentira para no depender del build de Astro. */
function fixtureDist(): { root: string; dist: string } {
    const root = mkdtempSync(path.join(tmpdir(), "tib-dist-"));
    const dist = path.join(root, "dist");
    const files: Record<string, string> = {
        "index.html": "<!doctype html><title>inicio</title><script>console.log(1)</script>",
        "404.html": "<!doctype html><title>404</title>pagina-404",
        "about.html": "<!doctype html>about",
        "ether/index.html": "<!doctype html>ether",
        "perfil/index.html": "<!doctype html>perfil",
        "_astro/app.abc123.css": "body{color:red}".repeat(100),
        "favicon.svg": "<svg/>",
        "solo-dir/nada.txt": "x",
        ".oculto": "secreto",
    };
    for (const [name, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dist, name)), { recursive: true });
        writeFileSync(path.join(dist, name), body);
    }
    writeFileSync(path.join(dist, "_astro/app.abc123.css.gz"), gzipSync(files["_astro/app.abc123.css"]!));
    writeFileSync(path.join(dist, ".csp.json"), JSON.stringify({ "index.html": ["'sha256-prueba'"] }));
    // Fuera de dist: no debe poder leerse.
    writeFileSync(path.join(root, "secreto.txt"), "NO-DEBE-SALIR");
    mkdirSync(path.join(root, "fuera"));
    writeFileSync(path.join(root, "fuera/index.html"), "NO-DEBE-SALIR");
    // Enlaces simbólicos: hacia fuera de dist no se siguen; dentro de dist sí.
    symlinkSync(path.join(root, "secreto.txt"), path.join(dist, "enlace-fuera.txt"));
    symlinkSync(path.join(root, "fuera"), path.join(dist, "carpeta-fuera"));
    symlinkSync(path.join(dist, "about.html"), path.join(dist, "enlace-dentro.html"));
    return { root, dist };
}

const fx = fixtureDist();
let server: ReturnType<typeof Bun.serve>;
let base: string;

function config(overrides: Partial<Config> = {}): Config {
    return { ...loadConfig({}), distDir: fx.dist, siteUrl: "https://theindiebrand.es", ...overrides };
}

beforeAll(() => {
    const app = createApp(config({ amayaDownloadUrl: "https://example.com/amaya.zip" }));
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
    base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
    server.stop(true);
    rmSync(fx.root, { recursive: true, force: true });
});

const get = (p: string, init: RequestInit = {}) => fetch(base + p, { redirect: "manual", ...init });

/** Petición HTTP en crudo, para rutas que fetch normalizaría (../, %2e%2e). */
async function raw(target: string): Promise<{ status: number; body: string }> {
    const chunks: string[] = [];
    const { promise, resolve } = Promise.withResolvers<void>();
    const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port: server.port!,
        socket: {
            data(_s, d) {
                chunks.push(Buffer.from(d).toString());
            },
            close() {
                resolve();
            },
        },
    });
    socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    await promise;
    const text = chunks.join("");
    return { status: Number(text.split(" ")[1]), body: text };
}

describe("web estática", () => {
    test("sirve / con cabeceras de caché, seguridad y CSP por hash", async () => {
        const r = await get("/");
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toContain("text/html");
        expect(r.headers.get("cache-control")).toBe("no-cache");
        expect(r.headers.get("x-content-type-options")).toBe("nosniff");
        expect(r.headers.get("x-frame-options")).toBe("DENY");
        expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
        const csp = r.headers.get("content-security-policy")!;
        expect(csp).toContain("script-src 'self' 'sha256-prueba'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain("https://cdn.discordapp.com");
        expect(csp).toContain("https://fonts.googleapis.com");
        expect(r.headers.get("x-robots-tag")).toBeNull();
        expect(await r.text()).toContain("inicio");
    });

    test("página sin hashes en el manifiesto cae a 'unsafe-inline'", async () => {
        const r = await get("/about");
        expect(r.headers.get("content-security-policy")).toContain("script-src 'self' 'unsafe-inline'");
    });

    test("extensión .html implícita", async () => {
        const r = await get("/about");
        expect(r.status).toBe(200);
        expect(await r.text()).toBe("<!doctype html>about");
    });

    test("/ether -> 301 /ether/ (conserva la query)", async () => {
        const a = await get("/ether");
        expect(a.status).toBe(301);
        expect(a.headers.get("location")).toBe("/ether/");
        const b = await get("/ether?x=1");
        expect(b.headers.get("location")).toBe("/ether/?x=1");
        const c = await get("/ether/");
        expect(c.status).toBe(200);
        expect(await c.text()).toBe("<!doctype html>ether");
    });

    test("carpeta sin index.html -> 404", async () => {
        expect((await get("/solo-dir")).status).toBe(404);
        expect((await get("/solo-dir/")).status).toBe(404);
    });

    test("/_astro/ es inmutable un año", async () => {
        const r = await get("/_astro/app.abc123.css");
        expect(r.status).toBe(200);
        expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        expect(r.headers.get("content-type")).toContain("text/css");
    });

    test("404 con dist/404.html", async () => {
        const r = await get("/no-existe");
        expect(r.status).toBe(404);
        expect(await r.text()).toContain("pagina-404");
        expect(r.headers.get("content-type")).toContain("text/html");
    });

    test("ETag / If-None-Match -> 304", async () => {
        const r = await get("/");
        const etag = r.headers.get("etag")!;
        expect(etag).toBeTruthy();
        const again = await get("/", { headers: { "if-none-match": etag } });
        expect(again.status).toBe(304);
        expect(await again.text()).toBe("");
        const other = await get("/", { headers: { "if-none-match": 'W/"otra"' } });
        expect(other.status).toBe(200);
    });

    test("variante precomprimida según Accept-Encoding", async () => {
        const gz = await fetch(base + "/_astro/app.abc123.css", { headers: { "accept-encoding": "gzip" } });
        expect(gz.headers.get("content-encoding")).toBe("gzip");
        expect(gz.headers.get("vary")).toBe("Accept-Encoding");
        expect(await gz.text()).toBe("body{color:red}".repeat(100)); // fetch descomprime
        const plain = await fetch(base + "/_astro/app.abc123.css", { headers: { "accept-encoding": "identity" } });
        expect(plain.headers.get("content-encoding")).toBeNull();
        expect(plain.headers.get("etag")).not.toBe(gz.headers.get("etag"));
        const q0 = await fetch(base + "/_astro/app.abc123.css", { headers: { "accept-encoding": "gzip;q=0" } });
        expect(q0.headers.get("content-encoding")).toBeNull();
    });

    test("una variante más antigua que el original no se sirve", async () => {
        const css = path.join(fx.dist, "_astro/app.abc123.css");
        const old = new Date(Date.now() - 60_000);
        utimesSync(`${css}.gz`, old, old);
        try {
            const r = await fetch(base + "/_astro/app.abc123.css", { headers: { "accept-encoding": "gzip" } });
            expect(r.headers.get("content-encoding")).toBeNull();
        } finally {
            const now = new Date();
            utimesSync(`${css}.gz`, now, now);
        }
    });

    test("HEAD sin cuerpo", async () => {
        const r = await get("/", { method: "HEAD" });
        expect(r.status).toBe(200);
        expect(await r.text()).toBe("");
    });

    test("ficheros ocultos, manifiesto y variantes .gz no se sirven", async () => {
        expect((await get("/.oculto")).status).toBe(404);
        expect((await get("/.csp.json")).status).toBe(404);
        expect((await get("/_astro/app.abc123.css.gz")).status).toBe(404);
    });

    test("path traversal", async () => {
        for (const p of [
            "/../secreto.txt",
            "/%2e%2e/secreto.txt",
            "/..%2fsecreto.txt",
            "/ether/..%2f..%2fsecreto.txt",
            "/%2e%2e%5csecreto.txt",
            "/ether/%2e%2e/%2e%2e/secreto.txt",
            "/index.html%00.css",
            "/%E0%A4%A",
        ]) {
            const r = await raw(p);
            expect(r.body).not.toContain("NO-DEBE-SALIR");
            expect([400, 404]).toContain(r.status);
        }
    });

    test("sin redirecciones abiertas con // o /\\ (protocol-relative)", async () => {
        for (const p of ["//ether", "/\\ether", "///ether?x=1", "//ether/", "/%2fether", "/ether//"]) {
            const r = await raw(p);
            expect(r.body).not.toMatch(/\r\nlocation:\s*\/\//i);
            expect(r.body).not.toMatch(/\r\nlocation:\s*\/\\/i);
        }
        expect((await raw("//ether")).status).toBe(404);
        expect((await raw("/\\ether")).status).toBe(404);
    });

    test("enlaces simbólicos que salen de dist no se siguen", async () => {
        for (const p of ["/enlace-fuera.txt", "/carpeta-fuera/", "/carpeta-fuera", "/carpeta-fuera/index.html"]) {
            const r = await raw(p);
            expect(r.body).not.toContain("NO-DEBE-SALIR");
            expect(r.status).toBe(404);
        }
        const dentro = await get("/enlace-dentro.html");
        expect(dentro.status).toBe(200);
        expect(await dentro.text()).toBe("<!doctype html>about");
    });

    test("Range: lo resuelve Bun.serve sobre el fichero (206/416) y no en la página 404", async () => {
        const ok = await get("/_astro/app.abc123.css", { headers: { range: "bytes=0-3", "accept-encoding": "identity" } });
        expect(ok.status).toBe(206);
        expect(await ok.text()).toBe("body");
        const fuera = await get("/_astro/app.abc123.css", { headers: { range: "bytes=99999-", "accept-encoding": "identity" } });
        expect(fuera.status).toBe(416);
        const nf = await get("/no-existe", { headers: { range: "bytes=0-3" } });
        expect(nf.status).toBe(404);
    });

    test("POST a una página -> 404", async () => {
        expect((await get("/", { method: "POST" })).status).toBe(404);
    });

    test("/perfil se sirve con noindex", async () => {
        const a = await get("/perfil");
        expect(a.status).toBe(301);
        const r = await get("/perfil/");
        expect(r.status).toBe(200);
        expect(r.headers.get("x-robots-tag")).toBe("noindex");
    });
});

describe("cabeceras y CSP", () => {
    test("cabeceras comunes en HTML, API y 404", async () => {
        for (const p of ["/", "/api/health", "/no-existe", "/_astro/app.abc123.css"]) {
            const r = await get(p);
            expect(r.headers.get("cross-origin-resource-policy")).toBe("same-site");
            expect(r.headers.get("cross-origin-opener-policy")).toBe("same-origin");
            expect(r.headers.get("permissions-policy")).toContain("camera=()");
            expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
        }
        expect((await get("/api/health")).headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    });

    test("scriptHashes: hash del texto del script, sin src (pero sí con data-src) y con CRLF normalizado", () => {
        const h = (s: string) => `'sha256-${new Bun.CryptoHasher("sha256").update(s).digest("base64")}'`;
        expect(scriptHashes("<script>a()</script>")).toEqual([h("a()")]);
        expect(scriptHashes('<script type="module" src="/x.js"></script>')).toEqual([]);
        expect(scriptHashes('<script data-src="x">b()</script>')).toEqual([h("b()")]);
        expect(scriptHashes("<script>\r\nc()\r</script>")).toEqual([h("\nc()\n")]);
        expect(scriptHashes("<SCRIPT>d()</script >")).toEqual([h("d()")]);
    });

    test("manifiesto ausente, inválido o desfasado: cae a 'unsafe-inline' y avisa una vez", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "tib-csp-"));
        try {
            const warnings: string[] = [];
            const csp = cspManifest(dir, (m) => warnings.push(m));
            // Como scripts/postbuild.ts: fichero temporal y rename (inodo nuevo), así el cambio se ve
            // aunque dos escrituras caigan en el mismo tic del reloj del sistema de ficheros.
            const write = (body: string) => {
                writeFileSync(path.join(dir, ".csp.json.tmp"), body);
                renameSync(path.join(dir, ".csp.json.tmp"), path.join(dir, ".csp.json"));
            };
            expect(csp("index.html")).toBeNull();
            expect(csp("index.html")).toBeNull();
            expect(warnings.length).toBe(1);
            expect(warnings[0]).toContain("unsafe-inline");

            write("{no es json");
            expect(csp("index.html")).toBeNull();
            expect(warnings.length).toBe(2);

            // Forma inesperada (un hash que no lo es): se trata como inválido, no se mete en la CSP.
            write(JSON.stringify({ "index.html": ["'unsafe-eval'"] }));
            expect(csp("index.html")).toBeNull();

            write(JSON.stringify({ "index.html": ["'sha256-AAAA'"] }));
            expect(csp("index.html")).toEqual(["'sha256-AAAA'"]);
            const before = warnings.length;
            expect(csp("otra.html")).toBeNull();
            expect(csp("otra.html")).toBeNull();
            expect(warnings.length).toBe(before + 1);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("API", () => {
    test("/api/health", async () => {
        const r = await get("/api/health");
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ ok: true });
        expect(r.headers.get("x-robots-tag")).toBe("noindex");
    });

    test("/api/* desconocido -> 404 JSON", async () => {
        for (const p of ["/api", "/api/", "/api/nada", "/api/health/x"]) {
            const r = await get(p);
            expect(r.status).toBe(404);
            expect(r.headers.get("content-type")).toBe("application/json");
            expect(await r.json()).toEqual({ error: "No encontrado" });
        }
        const post = await get("/api/health", { method: "POST" });
        expect(post.status).toBe(404);
    });

    test("/api/download/amaya redirige si hay URL", async () => {
        const r = await get("/api/download/amaya");
        expect(r.status).toBe(302);
        expect(r.headers.get("location")).toBe("https://example.com/amaya.zip");
    });

    test("/api/download/amaya sin URL -> 404 JSON", async () => {
        const app = createApp(config({ amayaDownloadUrl: undefined }));
        const r = await app.fetch(new Request("http://x/api/download/amaya"));
        expect(r.status).toBe(404);
        expect(await r.json()).toEqual({ error: "La descarga todavía no está disponible." });
    });

    test("/login y /logout", async () => {
        const app = createApp(config({ siteUrl: "https://theindiebrand.es", loginUrl: "https://login.theindiebrand.es" }));
        const a = await app.fetch(new Request("http://x/login"));
        expect(a.status).toBe(302);
        expect(a.headers.get("location")).toBe(
            "https://login.theindiebrand.es/login?redirect=https%3A%2F%2Ftheindiebrand.es%2Fperfil",
        );
        const b = await app.fetch(new Request("http://x/logout"));
        expect(b.status).toBe(302);
        expect(b.headers.get("location")).toBe("https://login.theindiebrand.es/logout?redirect=https%3A%2F%2Ftheindiebrand.es%2F");
    });
});

describe("configuración", () => {
    test("valores por defecto", () => {
        const c = loadConfig({});
        expect(c.port).toBe(3000);
        expect(c.siteUrl).toBe("https://theindiebrand.es");
        expect(c.loginUrl).toBe("https://login.theindiebrand.es");
        expect(c.databaseUrl).toBeUndefined();
        expect(c.loginTimeoutMs).toBe(3000);
    });

    test("normaliza orígenes y rechaza esquemas raros", () => {
        expect(loadConfig({ LOGIN_URL: "http://localhost:3001/" }).loginUrl).toBe("http://localhost:3001");
        expect(() => loadConfig({ LOGIN_URL: "javascript:alert(1)" })).toThrow();
    });

    test("PORT inválido no arranca en un puerto aleatorio", () => {
        expect(loadConfig({ PORT: "8080" }).port).toBe(8080);
        for (const bad of ["abc", "70000", "-1", "1.5"]) expect(() => loadConfig({ PORT: bad })).toThrow();
    });
});
