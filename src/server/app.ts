import { createAuth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/index.ts";
import { createDiscord } from "./discord.ts";
import { securityHeaders } from "./headers.ts";
import { json } from "./http.ts";
import { createStatic } from "./static.ts";
import { createStripe } from "./stripe/index.ts";
import { createTbc } from "./tbc/index.ts";

const isAdminPath = (path: string) => path === "/admin" || path.startsWith("/admin/");
const isApiPath = (path: string) => path === "/api" || path.startsWith("/api/");
const noindex = (path: string) => /^\/(perfil|suscribirse)(\/|$)/.test(path) || isApiPath(path) || isAdminPath(path);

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

    function getDb(): Promise<Db> {
        if (!config.databaseUrl) return Promise.reject(new Error("DATABASE_URL no configurada"));
        dbPromise ??= import("./db/index.ts")
            .then((m) => m.createDb(config.databaseUrl!))
            .catch((e) => {
                dbPromise = null;
                throw e;
            });
        return dbPromise;
    }

    const auth = createAuth(config, getDb);
    const tbc = createTbc({ config, auth, getDb });
    const stripe = createStripe({ config, auth, getDb });
    const discord = createDiscord(config.discordApiUrl);

    async function publicApi(req: Request, pathname: string): Promise<Response> {
        switch (pathname) {
            case "/api/health":
                return json(200, { ok: true }, { "Cache-Control": "no-store" });
            case "/api/me":
                return auth.me(req);
            case "/api/discord": {
                const info = await discord();
                return info
                    ? json(200, info, { "Cache-Control": "public, max-age=60" })
                    : json(503, { error: "Discord no responde" }, { "Cache-Control": "no-store" });
            }
            case "/api/download/amaya":
                return config.amayaDownloadUrl
                    ? new Response(null, { status: 302, headers: { Location: config.amayaDownloadUrl } })
                    : json(404, { error: "La descarga todavía no está disponible." });
            default:
                return json(404, { error: "No encontrado" });
        }
    }

    async function route(req: Request, url: URL): Promise<Response> {
        const { pathname } = url;
        const isRead = req.method === "GET" || req.method === "HEAD";

        // /admin does not exist for normal users
        if (isAdminPath(decoded(pathname))) return (await tbc.admin(req, url)) ?? files.notFound(req);

        // TBC api
        if (pathname.startsWith("/api/tbc/")) return tbc.api(req, pathname);
        // TBC shop
        if (stripe && pathname.startsWith("/api/stripe/")) return stripe(req, pathname);
        // api
        if (isApiPath(pathname)) return isRead ? publicApi(req, pathname) : json(404, { error: "No encontrado" });

        if (!isRead) return files.notFound(req);
        // session
        if (pathname === "/login") return auth.login(url.searchParams.get("plan"));
        if (pathname === "/logout") return auth.logout(req);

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

    async function renewSubscriptions() {
        if (config.databaseUrl) await (await getDb()).subscriptions.renewDue();
    }

    async function close() {
        if (dbPromise) await (await dbPromise.catch(() => null))?.close();
    }

    return { fetch, close, renewSubscriptions, cacheSize: auth.cacheSize };
}
