import { existsSync } from "node:fs";
import path from "node:path";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
if (!existsSync(config.distDir)) {
    console.warn(`No existe ${config.distDir}: ejecuta \`bun run build\` antes de arrancar.`);
} else if (!existsSync(path.join(config.distDir, ".csp.json"))) {
    console.warn(`No existe dist/.csp.json: las páginas saldrán con script-src 'unsafe-inline'. Ejecuta \`bun run build\` completo.`);
}

if (config.admins.size === 0) console.warn("ADMIN_DISCORD_IDS está vacía: nadie podrá entrar en /admin.");

const app = createApp(config);

const server = Bun.serve({
    port: config.port,
    hostname: config.host,
    development: false,
    // only small bodies are expected, cut any big upload
    maxRequestBodySize: 64 * 1024,
    idleTimeout: 30,
    fetch: app.fetch,
});

console.log(`The Indie Brand en http://localhost:${server.port}`);

// not in createApp, or every test would start its own timer. safe if two servers run it at once
const renew = () => app.renewSubscriptions().catch((e) => console.error(`[suscripciones] ${(e as Error)?.name ?? "error"}`));
void renew();
const timer = setInterval(renew, 10 * 60 * 1000);

async function shutdown() {
    clearInterval(timer);
    await server.stop();
    await app.close();
    process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
