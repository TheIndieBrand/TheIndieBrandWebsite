import { site } from "../data/site";

// SEO: descripciones con la longitud que muestran los buscadores y datos estructurados (schema.org, JSON-LD).
// Solo datos que ya están publicados en la web: nada de valoraciones, precios ni cifras inventadas.

/** Largo máximo de una meta description antes de que Google la recorte (unos 155-160 caracteres). */
export const DESCRIPTION_MAX = 158;

/** Por debajo de esto, una descripción hecha solo de frases enteras se queda corta y se prefiere cortar por palabra. */
const DESCRIPTION_MIN = 110;

/**
 * Meta description a partir de un texto largo: frases enteras mientras quepan; si así queda demasiado corta
 * (o ni la primera cabe), se corta en la última palabra completa y se añaden puntos suspensivos.
 */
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

/** Migas de pan: Inicio > página. */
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
    /** Ruta de la ficha en esta web ("/ubfb/"). */
    path: string;
    /** Tipo del proyecto en su JSON ("Bot de Discord", "Lenguaje", "Juego para Discord"...). */
    type: string;
    /** Web propia del proyecto (subdominio), si la tiene. */
    web?: string;
    /** Captura absoluta, si la hay. */
    image?: string;
}

/** Categoría de schema.org según el tipo que ya usa la web. */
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

/** Bloque JSON-LD listo para un <script type="application/ld+json">: sin "<" que pueda cerrar la etiqueta. */
export function jsonLd(nodes: object[]): string {
    return JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");
}
