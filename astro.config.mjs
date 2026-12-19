import { defineConfig } from "astro/config";

import tailwindcss from "@tailwindcss/vite";

// Salida estática: el servidor de Bun (server/index.ts) sirve `dist/` y la API vive en /api/*.
export default defineConfig({
    site: "https://theindiebrand.es",
    output: "static",
    server: { port: 4321 },

    vite: {
        plugins: [tailwindcss()],
    },
});