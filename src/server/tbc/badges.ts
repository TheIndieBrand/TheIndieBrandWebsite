// public api of the community badges. the images are drawn at build time (src/pages/insignias)
import { json } from "../http.ts";
import type { createStatic } from "../static.ts";
import { BADGES, MAX_LEVEL } from "./levels.ts";

export const badgeUrl = (siteUrl: string, id: string, format: "png" | "svg" = "png") => `${siteUrl}/api/tbc/badges/${id}.${format}`;

export function createBadges(siteUrl: string, files: ReturnType<typeof createStatic>) {
    const list = BADGES.map((b, i) => ({
        id: b.id,
        name: b.name,
        fromLevel: b.from,
        toLevel: (BADGES[i + 1]?.from ?? MAX_LEVEL + 1) - 1,
        image: badgeUrl(siteUrl, b.id),
        svg: badgeUrl(siteUrl, b.id, "svg"),
    }));

    // null if the path is not about badges
    return async function badges(req: Request, url: URL): Promise<Response | null> {
        const m = /^\/api\/tbc\/badges(?:\/([^/]+))?$/.exec(url.pathname);
        if (!m) return null;
        if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "método no permitido" }, { Allow: "GET" });
        if (!m[1]) return json(200, { badges: list }, { "Cache-Control": "public, max-age=3600" });
        // without extension, png
        const [, id, format = "png"] = /^([a-z]+)(?:\.(png|svg))?$/.exec(m[1]) ?? [];
        const image = BADGES.some((b) => b.id === id) ? await files.serve(req, new URL(`/insignias/${id}.${format}`, url)) : null;
        return image ?? json(404, { error: "esa insignia no existe" });
    };
}
