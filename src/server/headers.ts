import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export function securityHeaders(headers: Headers): Headers {
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    // no COEP: it would break the avatars from cdn.discordapp.com
    headers.set("Cross-Origin-Resource-Policy", "same-site");
    headers.set(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), " +
            "midi=(), magnetometer=(), gyroscope=(), accelerometer=(), display-capture=()",
    );
    if (!headers.has("Content-Security-Policy")) {
        headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
    return headers;
}

// astro's inline scripts are allowed by hash (scripts/postbuild.ts). without the manifest it falls back to 'unsafe-inline'
export function htmlCsp(scriptHashes: string[] | null): string {
    const scripts = scriptHashes ? ["'self'", ...scriptHashes].join(" ") : "'self' 'unsafe-inline'";
    return [
        "default-src 'self'",
        `script-src ${scripts}`,
        // style="" attributes need inline styles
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

// reloads the manifest when it changes, warns once per cause when it can't be used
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
            // nanoseconds, size and inode: fast writes or a rename don't leave stale data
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
        const hashes = data[relativeHtml];
        if (!hashes) once(`pagina:${relativeHtml}`, `${relativeHtml} no está en ${file}`);
        return hashes ?? null;
    };
}
