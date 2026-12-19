/**
 * TBC dentro de la web: la API para servicios (/api/tbc/*) y el panel de administración (/admin).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BusyError, type createAuth } from "../auth.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db/index.ts";
import { cspManifest, htmlCsp } from "../headers.ts";
import { createAdmin, type AdminPage } from "./admin.ts";
import { createTbcApi } from "./api.ts";
import { createStore } from "./store.ts";

/** Hueco de src/pages/admin/index.astro donde va el contenido del panel. */
export const ADMIN_SLOT = "<div data-admin-slot></div>";

export function createTbc(deps: { config: Config; auth: ReturnType<typeof createAuth>; getDb: () => Promise<Db> }) {
    const { config, auth, getDb } = deps;
    const csp = cspManifest(config.distDir);

    async function render(status: number, page: AdminPage): Promise<Response> {
        const shell = await readFile(path.join(config.distDir, "admin", "index.html"), "utf8");
        // Mejor un error que un panel vacío si la página de Astro cambia y pierde el hueco.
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
        /** null = no es administrador, no se puede comprobar o la ruta no existe: el llamante da la 404 de la web. */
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
                return await createTbcApi({ db, store: createStore(db), auth, canBuy: config.stripe !== undefined }).handle(req, pathname);
            } catch (e) {
                // Nunca se registran cuerpos, claves ni cookies.
                console.error(`[tbc] ${config.databaseUrl ? ((e as Error)?.name ?? "error") : "sin DATABASE_URL"} en ${req.method} ${pathname}`);
                return new Response(JSON.stringify({ error: "servicio de TBC no disponible" }), {
                    status: 503,
                    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
                });
            }
        },
    };
}
