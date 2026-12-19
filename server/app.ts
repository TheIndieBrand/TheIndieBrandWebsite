import { createAuth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/index.ts";
import { createDiscord } from "./discord.ts";
import { securityHeaders } from "./headers.ts";
import { createStatic } from "./static.ts";
import { createStripe } from "./stripe/index.ts";
import { createTbc } from "./tbc/index.ts";

const API_HEADERS = { "Content-Type": "application/json", "X-Robots-Tag": "noindex" };

function apiJson(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } });
}

/** Rutas que no deben indexarse. */
function noindex(pathname: string): boolean {
    return (
        pathname === "/perfil" ||
        pathname.startsWith("/perfil/") ||
        pathname === "/api" ||
        pathname.startsWith("/api/") ||
        pathname === "/admin" ||
        pathname.startsWith("/admin/")
    );
}

const isAdminPath = (p: string) => p === "/admin" || p.startsWith("/admin/");

/** Ruta sin codificar, para que /%61dmin no se cuele hasta los ficheros estáticos. */
function decoded(pathname: string): string {
    try {
        return decodeURIComponent(pathname);
    } catch {
        return pathname;
    }
}

export function createApp(config: Config) {
    const files = createStatic(config.distDir);
    let dbPromise: Promise<Db> | null = null;

    /** Importa Drizzle y crea el pool la primera vez que hace falta; lo comparten la sesión, la API y el panel. */
    function getDb(): Promise<Db> {
        if (!config.databaseUrl) return Promise.reject(new Error("DATABASE_URL no configurada"));
        dbPromise ??= import("./db/index.ts")
            .then((m) => m.createDb(config.databaseUrl!))
            .catch((e) => {
                dbPromise = null; // que la siguiente petición lo vuelva a intentar
                throw e;
            });
        return dbPromise;
    }

    const auth = createAuth(config, getDb);
    const tbc = createTbc({ config, auth, getDb });
    const stripe = createStripe({ config, auth, getDb });
    const discord = createDiscord(config.discordApiUrl);

    async function route(req: Request, url: URL): Promise<Response> {
        const { pathname } = url;
        const read = req.method === "GET" || req.method === "HEAD";

        // --- Panel de administración -------------------------------------------
        // Para quien no es administrador, /admin es una página que no existe.
        if (isAdminPath(decoded(pathname))) return (await tbc.admin(req, url)) ?? files.notFound(req);

        // --- API de TBC (servicios con clave, y /me con sesión) ------------------
        if (pathname.startsWith("/api/tbc/")) return tbc.api(req, pathname);

        // --- Compra de TBC -----------------------------------------------------
        if (stripe && pathname.startsWith("/api/stripe/")) return stripe(req, pathname);

        // --- API ---------------------------------------------------------------
        if (pathname === "/api" || pathname.startsWith("/api/")) {
            if (read) {
                if (pathname === "/api/health") return apiJson(200, { ok: true }, { "Cache-Control": "no-store" });
                if (pathname === "/api/me") return auth.me(req);
                if (pathname === "/api/discord") {
                    const info = await discord();
                    return info
                        ? apiJson(200, info, { "Cache-Control": "public, max-age=60" })
                        : apiJson(503, { error: "Discord no responde" }, { "Cache-Control": "no-store" });
                }
                if (pathname === "/api/download/amaya") {
                    if (!config.amayaDownloadUrl) {
                        return apiJson(404, { error: "La descarga todavía no está disponible." });
                    }
                    return new Response(null, { status: 302, headers: { Location: config.amayaDownloadUrl } });
                }
            }
            return apiJson(404, { error: "No encontrado" });
        }

        if (!read) return files.notFound(req);

        // --- Sesión ------------------------------------------------------------
        if (pathname === "/entrar") return auth.login();
        if (pathname === "/salir") return auth.logout(req);

        // --- Web estática (Astro) ---------------------------------------------
        return (await files.serve(req, url)) ?? files.notFound(req);
    }

    async function fetch(req: Request): Promise<Response> {
        const url = new URL(req.url);
        let res: Response;
        try {
            res = await route(req, url);
        } catch (e) {
            console.error(`[server] ${(e as Error)?.name ?? "error"} en ${req.method} ${url.pathname}`);
            res = new Response("Error interno", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        securityHeaders(res.headers);
        if (noindex(url.pathname)) res.headers.set("X-Robots-Tag", "noindex");
        return res;
    }

    async function close() {
        if (dbPromise) await (await dbPromise.catch(() => null))?.close();
    }

    return { fetch, close, cacheSize: auth.cacheSize };
}
