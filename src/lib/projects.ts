import { getCollection, type CollectionEntry } from "astro:content";
import { site } from "../data/site";

/** Datos del JSON más su `id` (el nombre del fichero: "spagency", "ubfb"...). */
export type Project = CollectionEntry<"projects">["data"] & { id: string };

/** Proyectos ordenados por el campo `order` de cada JSON. */
export async function getProjects(): Promise<Project[]> {
    return (await getCollection("projects")).map((p) => ({ ...p.data, id: p.id })).sort((a, b) => a.order - b.order);
}

/** Una descripción vacía, que empieza por "TODO" o que solo dice "Próximamente." es un pendiente: no se muestra tal cual. */
export function isPending(text: string | null | undefined): boolean {
    return !text || /^\s*TODO\b/i.test(text) || /^\s*Próximamente\.?\s*$/i.test(text);
}

export function isExternal(url: string): boolean {
    return /^https?:\/\//.test(url);
}

/** Destino legible: "ubfb.theindiebrand.es" o "theindiebrand.es/amaya". */
export function destination(url: string): string {
    return isExternal(url) ? new URL(url).host : `${site.domain}${url.replace(/\/$/, "")}`;
}

/** Página propia del proyecto dentro de esta web, si tiene `details`. Con "/" final: es la URL canónica y evita la redirección. */
export function pageOf(p: Project): string | undefined {
    return p.details ? `/${p.id}/` : undefined;
}

/** Adónde lleva la fila del proyecto: su página si la tiene; si no, su destino. */
export function hrefOf(p: Project): string {
    return pageOf(p) ?? p.url;
}

/** Dirección legible sin protocolo: "github.com/TheIndieBrand/ubfb". */
export function host(url: string): string {
    const u = new URL(url);
    return u.host.replace(/^www\./, "") + u.pathname.replace(/\/$/, "");
}
