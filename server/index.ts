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
    // Solo hay cuerpos pequeños (API de TBC y formularios del panel): se corta cualquier subida grande.
    maxRequestBodySize: 64 * 1024,
    idleTimeout: 30,
    fetch: app.fetch,
});

console.log(`The Indie Brand en http://localhost:${server.port}`);

async function shutdown() {
    await server.stop();
    await app.close();
    process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
