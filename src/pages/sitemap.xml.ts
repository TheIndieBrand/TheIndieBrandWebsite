import type { APIRoute } from "astro";
import { getProjects } from "../lib/projects";

// Sitemap para buscadores: portada, fichas de proyecto, /amaya, /ether y /docs. No entran /perfil (privada) ni la 404.
// Las rutas acaban en "/" porque así son las canónicas (el servidor redirige /ubfb a /ubfb/).
export const GET: APIRoute = async ({ site }) => {
    const reserved = new Set(["amaya", "ether", "404", "api", "admin", "docs", "privacidad", "terminos"]);
    const projects = await getProjects();
    const paths = [
        "/",
        ...projects.filter((p) => p.details && !reserved.has(p.id)).map((p) => `/${p.id}/`),
        "/amaya/",
        "/ether/",
        "/docs/",
    ];
    const urls = paths.map((p) => `  <url><loc>${new URL(p, site).href}</loc></url>`).join("\n");
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
    return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
