import type { ImageMetadata } from "astro";
import dischord from "../assets/projects/dischord.png";
import nagatoro from "../assets/projects/nagatoro.png";
import serlink from "../assets/projects/serlink.png";
import spagency from "../assets/projects/spagency.png";
import ubfb from "../assets/projects/ubfb.png";
import { site } from "../data/site";
import type { IconName } from "./icons";

export type Status = "Activo" | "En desarrollo" | "Pausado";

export const STATUSES: Status[] = ["Activo", "En desarrollo", "Pausado"];

export interface Project {
    id: string;
    name: string;
    icon: IconName;
    type: string;
    status: Status;
    // the project's own site, outside this one
    url?: string;
    screenshot?: ImageMetadata;
}

// only what several pages share, the rest of the text lives in each page. array order is display order
export const projects = [
    { id: "amaya", name: "Amaya", icon: "flower1", type: "Aplicación", status: "En desarrollo" },
    { id: "nagatoro", name: "Nagatoro", icon: "chat-heart", type: "Bot de Discord con IA", status: "Activo", url: "https://nagatoro.theindiebrand.es", screenshot: nagatoro },
    { id: "ubfb", name: "UBFB", icon: "person-slash", type: "Blacklist", status: "Activo", url: "https://ubfb.theindiebrand.es", screenshot: ubfb },
    { id: "dischord", name: "DisChord", icon: "terminal", type: "Lenguaje", status: "En desarrollo", url: "https://dischord.theindiebrand.es", screenshot: dischord },
    { id: "spagency", name: "SP Agency", icon: "shield-lock", type: "Bot de Discord", status: "Activo", url: "https://spagency.theindiebrand.es", screenshot: spagency },
    { id: "serlink", name: "Serlink", icon: "journal-text", type: "Segundo cerebro", status: "Activo", url: "https://serlink.theindiebrand.es", screenshot: serlink },
    { id: "spaceflighter", name: "Spaceflighter", icon: "rocket-takeoff", type: "Juego para Discord", status: "Pausado", url: "https://github.com/devEthan6737/spaceflighter" },
] as const satisfies readonly Project[];

export type ProjectId = (typeof projects)[number]["id"];

export function getProject(id: ProjectId): Project & { id: ProjectId } {
    return projects.find((p) => p.id === id)!;
}

// trailing slash is the canonical url, it avoids a redirect
export function pageOf(project: { id: string }): string {
    return `/${project.id}/`;
}

export function isExternal(url: string): boolean {
    return /^https?:\/\//.test(url);
}

export function destination(url: string): string {
    return isExternal(url) ? new URL(url).host : `${site.domain}${url.replace(/\/$/, "")}`;
}

export function host(url: string): string {
    const parsed = new URL(url);
    return parsed.host.replace(/^www\./, "") + parsed.pathname.replace(/\/$/, "");
}
