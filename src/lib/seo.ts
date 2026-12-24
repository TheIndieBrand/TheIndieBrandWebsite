import { site } from "../data/site";

// only data already published on the site: no made up ratings, prices or numbers

// longest meta description before google cuts it
export const DESCRIPTION_MAX = 158;

const DESCRIPTION_MIN = 110;

// whole sentences while they fit, otherwise cut at the last word with an ellipsis
export function metaDescription(text: string, max = DESCRIPTION_MAX): string {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length <= max) return clean;
    const sentences = clean.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [];
    let out = "";
    for (const s of sentences) {
        if ((out + s).trim().length > max) break;
        out += s;
    }
    if (out.trim().length >= DESCRIPTION_MIN) return out.trim();
    const cut = clean.slice(0, max - 1);
    return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:\s]+$/, "")}…`;
}

const url = (path: string) => new URL(path, site.url).href;

export const ids = {
    org: url("/#organizacion"),
    website: url("/#web"),
    ether: url("/ether/#persona"),
};

export function organization() {
    return {
        "@type": "Organization",
        "@id": ids.org,
        name: site.name,
        alternateName: "TIB",
        url: url("/"),
        logo: url("/apple-touch-icon.png"),
        foundingDate: "2022",
        founder: { "@id": ids.ether },
        sameAs: [site.githubOrg],
    };
}

export function website() {
    return {
        "@type": "WebSite",
        "@id": ids.website,
        name: site.name,
        url: url("/"),
        inLanguage: "es",
        publisher: { "@id": ids.org },
    };
}

export function ether() {
    return {
        "@type": "Person",
        "@id": ids.ether,
        name: "ether",
        url: url("/ether/"),
        jobTitle: "Desarrollador",
        sameAs: [site.github],
    };
}

export function profilePage() {
    return { "@type": "ProfilePage", url: url("/ether/"), inLanguage: "es", isPartOf: { "@id": ids.website }, mainEntity: { "@id": ids.ether } };
}

export function breadcrumbs(name: string, path: string) {
    return {
        "@type": "BreadcrumbList",
        itemListElement: [
            { "@type": "ListItem", position: 1, name: "Inicio", item: url("/") },
            { "@type": "ListItem", position: 2, name, item: url(path) },
        ],
    };
}

interface AppInput {
    name: string;
    description: string;
    path: string;
    type: string;
    web?: string;
    image?: string;
}

function category(type: string): string {
    if (/juego/i.test(type)) return "GameApplication";
    if (/lenguaje|aplicaci[oó]n/i.test(type)) return "DeveloperApplication";
    return "CommunicationApplication";
}

export function softwareApp(a: AppInput) {
    return {
        "@type": "SoftwareApplication",
        name: a.name,
        description: a.description,
        url: url(a.path),
        applicationCategory: category(a.type),
        inLanguage: "es",
        publisher: { "@id": ids.org },
        ...(a.web ? { sameAs: [a.web] } : {}),
        ...(a.image ? { image: a.image } : {}),
    };
}

// no "<" so it can't close the script tag
export function jsonLd(nodes: object[]): string {
    return JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");
}
