import { readFile } from "node:fs/promises";
import path from "node:path";
import { BusyError, type createAuth } from "../auth.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import { cspManifest, htmlCsp } from "../headers.ts";
import { privateJson } from "../http.ts";
import { createAdmin } from "./admin.ts";
import { createTbcApi } from "./api.ts";
import { createStore } from "./store.ts";
import type { AdminPage } from "./views.ts";

export const ADMIN_SLOT = "<div data-admin-slot></div>";

export function createTbc(deps: { config: Config; auth: ReturnType<typeof createAuth>; getDb: () => Promise<Db> }) {
    const { config, auth, getDb } = deps;
    const csp = cspManifest(config.distDir);

    async function render(status: number, page: AdminPage): Promise<Response> {
        const shell = await readFile(path.join(config.distDir, "admin", "index.html"), "utf8");
        // better an error than an empty panel if the astro page loses its slot
        if (!shell.includes(ADMIN_SLOT)) throw new Error("dist/admin/index.html no tiene el hueco del panel");
        const body = shell
            .replace(/<title>[^<]*<\/title>/, () => `<title>${page.title}</title>`)
            .replace(ADMIN_SLOT, () => `<div class="admin">${page.content}</div>`);
        return new Response(body, {
            status,
            headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "private, no-store",
                "Content-Security-Policy": htmlCsp(csp("admin/index.html")),
            },
        });
    }

    return {
        // null: the caller answers with the normal 404
        async admin(req: Request, url: URL): Promise<Response | null> {
            if (!config.databaseUrl || config.admins.size === 0) return null;
            let identity;
            try {
                identity = await auth.identify(req);
            } catch (e) {
                console.error(`[admin] sin poder comprobar la sesión: ${e instanceof BusyError ? "LoginServer ocupado" : (e as Error).message}`);
                return null;
            }
            if (!identity || !config.admins.has(identity.id)) return null;
            const db = await getDb();
            return createAdmin({ db, store: createStore(db), siteUrl: config.siteUrl, render }).handle(req, url, identity);
        },

        async api(req: Request, pathname: string): Promise<Response> {
            try {
                const db = await getDb();
                return await createTbcApi({ db, store: createStore(db), auth, canBuy: config.stripe !== undefined, siteUrl: config.siteUrl }).handle(req, pathname);
            } catch (e) {
                // never log bodies, keys or cookies
                console.error(`[tbc] ${config.databaseUrl ? ((e as Error)?.name ?? "error") : "sin DATABASE_URL"} en ${req.method} ${pathname}`);
                return privateJson(503, { error: "servicio de TBC no disponible" });
            }
        },
    };
}
