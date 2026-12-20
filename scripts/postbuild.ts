// runs after `astro build`: stores the hash of every inline script in dist/.csp.json
// and precompresses text files so the server never compresses on the fly
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const dist = path.resolve(import.meta.dir, "..", "dist");
const COMPRESSIBLE = new Set([".html", ".css", ".js", ".mjs", ".svg", ".json", ".txt", ".xml", ".webmanifest", ".ico"]);
const MIN_SIZE = 512;
// only keep a variant if it saves at least 10%
const MIN_SAVING = 0.9;

async function walk(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await walk(full)));
        else if (entry.isFile()) out.push(full);
    }
    return out;
}

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
// a real `src` attribute, not `data-src`
const SRC_ATTR = /(?:^|\s)src\s*=/i;

export function scriptHashes(html: string): string[] {
    const hashes = new Set<string>();
    for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT)) {
        if (SRC_ATTR.test(attrs ?? "")) continue;
        // the html parser turns CRLF into LF before the browser hashes the script
        const text = (body ?? "").replace(/\r\n?/g, "\n");
        const digest = new Bun.CryptoHasher("sha256").update(text).digest("base64");
        hashes.add(`'sha256-${digest}'`);
    }
    return [...hashes];
}

async function main() {
    const files = (await walk(dist)).filter((f) => !f.endsWith(".br") && !f.endsWith(".gz") && !path.basename(f).startsWith("."));
    const csp: Record<string, string[]> = {};
    let before = 0;
    let afterBr = 0;
    let afterGz = 0;
    let count = 0;

    for (const file of files) {
        const ext = path.extname(file).toLowerCase();
        if (!COMPRESSIBLE.has(ext)) continue;
        const data = await readFile(file);
        if (ext === ".html") csp[path.relative(dist, file).split(path.sep).join("/")] = scriptHashes(data.toString("utf8"));
        if (data.length < MIN_SIZE) continue;

        const br = brotliCompressSync(data, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
        });
        const gz = gzipSync(data, { level: 9 });
        before += data.length;
        count++;
        if (br.length < data.length * MIN_SAVING) {
            await writeFile(`${file}.br`, br);
            afterBr += br.length;
        } else afterBr += data.length;
        if (gz.length < data.length * MIN_SAVING) {
            await writeFile(`${file}.gz`, gz);
            afterGz += gz.length;
        } else afterGz += data.length;
    }

    // atomic write, the server may be reading the manifest
    const manifest = path.join(dist, ".csp.json");
    await writeFile(`${manifest}.tmp`, JSON.stringify(csp));
    await rename(`${manifest}.tmp`, manifest);

    const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
    console.log(
        `postbuild: ${Object.keys(csp).length} páginas con CSP por hash; ${count} ficheros precomprimidos ` +
            `(${kb(before)} -> br ${kb(afterBr)}, gzip ${kb(afterGz)})`,
    );
}

if (import.meta.main) await main();
