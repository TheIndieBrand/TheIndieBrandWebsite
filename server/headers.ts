import { readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Cabeceras de seguridad comunes a todas las respuestas. */
export function securityHeaders(headers: Headers): Headers {
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    // Otros sitios no pueden incrustar nuestros recursos con <img>/<script> (sí los rastreadores de enlaces).
    // No se pone COEP: rompería los avatares de cdn.discordapp.com.
    headers.set("Cross-Origin-Resource-Policy", "same-site");
    headers.set(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), " +
            "midi=(), magnetometer=(), gyroscope=(), accelerometer=(), display-capture=()",
    );
    if (!headers.has("Content-Security-Policy")) {
        // Respuestas que no son HTML (JSON, imágenes, CSS): no cargan nada.
        headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
    return headers;
}

/**
 * CSP de las páginas HTML. Los <script> en línea de Astro se permiten por hash:
 * scripts/postbuild.ts calcula los hashes de cada página y los deja en
 * dist/.csp.json. Si ese fichero no existe (build sin postbuild), se cae a
 * 'unsafe-inline' para no romper la web.
 */
export function htmlCsp(scriptHashes: string[] | null): string {
    const scripts = scriptHashes ? ["'self'", ...scriptHashes].join(" ") : "'self' 'unsafe-inline'";
    return [
        "default-src 'self'",
        `script-src ${scripts}`,
        // Astro y la web usan atributos style="", así que los estilos en línea hacen falta.
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https://cdn.discordapp.com",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join("; ");
}

type Manifest = Record<string, string[]>;

function isManifest(value: unknown): value is Manifest {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return Object.values(value).every(
        (v) => Array.isArray(v) && v.every((h) => typeof h === "string" && /^'sha(256|384|512)-[A-Za-z0-9+/=]+'$/.test(h)),
    );
}

/**
 * Lee dist/.csp.json y lo recarga si cambia (p. ej. tras un build con el servidor en marcha).
 * Si falta, no se puede leer o una página no aparece, la CSP cae a 'unsafe-inline' para no
 * romper la web, pero se avisa en el registro (una vez por causa) para que no pase inadvertido.
 */
export function cspManifest(distDir: string, warn: (msg: string) => void = console.warn) {
    const file = path.join(distDir, ".csp.json");
    let version = "";
    let data: Manifest | null = null;
    const warned = new Set<string>();
    const once = (key: string, msg: string) => {
        if (warned.size > 256 || warned.has(key)) return;
        warned.add(key);
        warn(`[csp] ${msg}: se usa script-src 'unsafe-inline'. Ejecuta \`bun run build\` completo (con scripts/postbuild.ts).`);
    };

    return (relativeHtml: string): string[] | null => {
        let current: string;
        try {
            // Nanosegundos, tamaño e inodo: dos escrituras en el mismo milisegundo o un rename no dejan datos viejos.
            const st = statSync(file, { bigint: true });
            current = `${st.mtimeNs}:${st.size}:${st.ino}`;
        } catch {
            version = "";
            data = null;
            once("falta", `no existe ${file}`);
            return null;
        }
        if (current !== version) {
            try {
                const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
                data = isManifest(parsed) ? parsed : null;
            } catch {
                data = null;
            }
            version = current;
            if (data) warned.clear();
        }
        if (!data) {
            once(`invalido:${version}`, `${file} no es válido`);
            return null;
        }
        // Una página que no está en el manifiesto significa que está desfasado: no se bloquea, se avisa.
        const hashes = data[relativeHtml];
        if (!hashes) once(`pagina:${relativeHtml}`, `${relativeHtml} no está en ${file}`);
        return hashes ?? null;
    };
}
