import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { cspManifest, htmlCsp } from "./headers.ts";

const IMMUTABLE = "public, max-age=31536000, immutable";
const SHORT = "public, max-age=300";
/** Páginas: se revalidan siempre (304 por ETag), para que un despliegue se vea al momento. */
const PAGE = "no-cache";

/** Extensiones que scripts/postbuild.ts precomprime (.br / .gz). */
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".mjs", ".svg", ".json", ".txt", ".xml", ".webmanifest", ".ico"]);

interface Found {
    file: string;
    size: number;
    mtimeMs: number;
}

function etagFor(f: Found, encoding: string): string {
    const base = `${f.size.toString(16)}-${Math.trunc(f.mtimeMs).toString(16)}`;
    return `W/"${encoding ? `${base}-${encoding}` : base}"`;
}

function notModified(req: Request, etag: string, mtimeMs: number): boolean {
    const inm = req.headers.get("if-none-match");
    if (inm !== null) {
        return inm.split(",").some((t) => {
            const v = t.trim();
            return v === "*" || v === etag || v.replace(/^W\//, "") === etag.replace(/^W\//, "");
        });
    }
    const ims = req.headers.get("if-modified-since");
    if (ims) {
        const since = Date.parse(ims);
        return !Number.isNaN(since) && Math.floor(mtimeMs / 1000) * 1000 <= since;
    }
    return false;
}

/** ¿Acepta el cliente esta codificación? (respeta q=0) */
function accepts(header: string, encoding: string): boolean {
    for (const part of header.split(",")) {
        const [name, ...params] = part.trim().toLowerCase().split(";");
        if (name !== encoding) continue;
        const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
        return !q || Number(q.slice(2)) > 0;
    }
    return false;
}

export type StaticResult = Response | null;

export function createStatic(distDir: string) {
    const root = path.resolve(distDir);
    const csp = cspManifest(root);

    /**
     * ¿Está `file` dentro de dist/ una vez resueltos los enlaces simbólicos? Un enlace
     * que apunte fuera (p. ej. copiado desde public/) no se sigue. El realpath de la
     * raíz no se guarda: dist/ puede ser un enlace que se cambia en cada despliegue.
     */
    async function inside(file: string): Promise<boolean> {
        try {
            const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
            return realFile === realRoot || realFile.startsWith(realRoot + path.sep);
        } catch {
            return false;
        }
    }

    async function findFile(file: string): Promise<Found | "dir" | null> {
        try {
            const s = await stat(file);
            if (!s.isFile() && !s.isDirectory()) return null;
            if (!(await inside(file))) return null;
            return s.isFile() ? { file, size: s.size, mtimeMs: s.mtimeMs } : "dir";
        } catch {
            return null;
        }
    }

    async function exists(file: string): Promise<boolean> {
        const f = await findFile(file);
        return f !== null && f !== "dir";
    }

    /**
     * Traduce la ruta de la URL a un fichero dentro de dist/. Devuelve null si la
     * ruta es inválida o intenta salir de la carpeta (path traversal), o si toca
     * ficheros ocultos o variantes precomprimidas.
     */
    function resolve(pathname: string): string | null {
        let decoded: string;
        try {
            decoded = decodeURIComponent(pathname);
        } catch {
            return null;
        }
        if (decoded.includes("\0") || decoded.includes("\\")) return null;
        // Segmentos vacíos (`//x`): el parser de URL convierte `/\x` en `//x`, y un
        // `Location: //x/` en la redirección a la carpeta sería un salto a otro host.
        if (decoded.includes("//")) return null;
        const segments = decoded.split("/");
        if (segments.some((s) => s === ".." || s.startsWith("."))) return null;
        const full = path.resolve(root, `.${path.posix.normalize(decoded)}`);
        if (full !== root && !full.startsWith(root + path.sep)) return null;
        if (full.endsWith(".br") || full.endsWith(".gz")) return null;
        return full;
    }

    async function respond(req: Request, f: Found, status = 200, cacheControl?: string): Promise<Response> {
        const rel = path.relative(root, f.file);
        const ext = path.extname(f.file).toLowerCase();
        const headers = new Headers();
        headers.set(
            "Cache-Control",
            cacheControl ?? (rel.startsWith(`_astro${path.sep}`) ? IMMUTABLE : rel.endsWith(".html") ? PAGE : SHORT),
        );
        const type = Bun.file(f.file).type;
        headers.set("Content-Type", type);
        if (ext === ".html") headers.set("Content-Security-Policy", htmlCsp(csp(rel.split(path.sep).join("/"))));

        // Variante precomprimida, si existe y el cliente la acepta.
        let body = f;
        let encoding = "";
        if (COMPRESSIBLE.has(ext)) {
            headers.set("Vary", "Accept-Encoding");
            const accept = req.headers.get("accept-encoding") ?? "";
            for (const [enc, suffix] of [["br", ".br"], ["gzip", ".gz"]] as const) {
                if (!accepts(accept, enc)) continue;
                const variant = await findFile(f.file + suffix);
                // Una variante más antigua que el original está desfasada (build sin postbuild): se ignora.
                if (variant && variant !== "dir" && variant.mtimeMs >= f.mtimeMs) {
                    body = variant;
                    encoding = enc;
                    headers.set("Content-Encoding", enc);
                    break;
                }
            }
        }

        const etag = etagFor(f, encoding);
        headers.set("ETag", etag);
        headers.set("Last-Modified", new Date(f.mtimeMs).toUTCString());
        if (status === 200 && notModified(req, etag, f.mtimeMs)) {
            return new Response(null, { status: 304, headers });
        }
        headers.set("Content-Length", String(body.size));
        // Bun.file() se envía en streaming (sendfile cuando puede), sin cargarlo en memoria.
        return new Response(req.method === "HEAD" ? null : Bun.file(body.file), { status, headers });
    }

    /** Sirve un fichero de dist/ o devuelve null si no existe. */
    async function serve(req: Request, url: URL): Promise<StaticResult> {
        const full = resolve(url.pathname);
        if (!full) return null;

        if (url.pathname.endsWith("/")) {
            const index = await findFile(path.join(full, "index.html"));
            return index && index !== "dir" ? respond(req, index) : null;
        }

        const found = await findFile(full);
        if (found === "dir") {
            // Igual que express.static: /ether -> /ether/ (conserva la query).
            if (!(await exists(path.join(full, "index.html")))) return null;
            return new Response(null, {
                status: 301,
                headers: { Location: `${url.pathname}/${url.search}`, "Cache-Control": SHORT },
            });
        }
        if (found) return respond(req, found);

        // Extensión .html implícita: /pagina -> pagina.html
        if (!path.extname(full)) {
            const html = await findFile(`${full}.html`);
            if (html && html !== "dir") return respond(req, html);
        }
        return null;
    }

    async function notFound(req: Request): Promise<Response> {
        const page = await findFile(path.join(root, "404.html"));
        if (page && page !== "dir") return respond(req, page, 404, "public, max-age=0");
        return new Response("No encontrado", {
            status: 404,
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=0" },
        });
    }

    return { serve, notFound };
}
