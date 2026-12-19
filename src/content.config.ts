import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";
import { iconNames } from "./lib/icons";

// Enlace con su clase: decide el icono y el orden en la ficha del proyecto.
const link = z.object({
    label: z.string(),
    href: z.string(),
    kind: z.enum(["web", "code", "docs", "download", "package", "discord"]),
    // Aclaración corta bajo el enlace (p. ej. "Servidor, web y paquete").
    note: z.string().optional(),
});

// Bloques de contenido de la página de un proyecto. Todo sale de fuentes reales (README, docs, web):
// cada proyecto lista sus fuentes en `details.sources`.
const block = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("steps"),
        id: z.string(),
        title: z.string(),
        lede: z.string().optional(),
        steps: z.array(z.object({ title: z.string(), text: z.string().optional(), code: z.string().optional() })),
    }),
    z.object({
        type: z.literal("table"),
        id: z.string(),
        title: z.string(),
        lede: z.string().optional(),
        columns: z.array(z.string()),
        rows: z.array(z.array(z.string())),
        // Índices de columna que se pintan en monoespaciada (comandos, rutas).
        mono: z.array(z.number()).optional(),
        // Columna por la que se agrupan las filas (se pinta como subtítulo y no como celda).
        groupBy: z.number().optional(),
    }),
    z.object({
        type: z.literal("code"),
        id: z.string(),
        title: z.string(),
        lede: z.string().optional(),
        blocks: z.array(z.object({ label: z.string(), lang: z.string(), code: z.string() })),
    }),
    z.object({
        type: z.literal("list"),
        id: z.string(),
        title: z.string(),
        lede: z.string().optional(),
        items: z.array(z.object({ title: z.string(), text: z.string(), href: z.string().optional(), linkLabel: z.string().optional() })),
    }),
]);

// Cada proyecto es un .json en src/content/projects. La lista de la home se genera con ellos.
const projects = defineCollection({
    loader: glob({ pattern: "*.json", base: "./src/content/projects" }),
    schema: ({ image }) =>
        z.object({
            name: z.string(),
            // Nombre de un icono de Bootstrap Icons registrado en src/lib/icons.ts (p. ej. "flower1")
            icon: z.enum(iconNames),
            type: z.string(),
            status: z.enum(["Activo", "En desarrollo", "Pausado"]),
            description: z.string(),
            // Destino propio del proyecto: ruta interna (/amaya) o URL externa (https://...).
            // Si el proyecto tiene `details`, la portada enlaza a su página (theindiebrand.es/<id>) y esta URL
            // aparece dentro como "Web".
            url: z.string(),
            order: z.number(),
            // Captura real de la web del proyecto (ruta relativa a este JSON, p. ej. "../../assets/projects/ubfb.png").
            // Solo capturas de verdad: si no hay, el proyecto se muestra sin imagen.
            screenshot: z
                .object({
                    src: image(),
                    alt: z.string(),
                })
                .optional(),
            // Página propia del proyecto. Opcional: sin ella, la portada enlaza directamente a `url`.
            details: z
                .object({
                    lede: z.string(),
                    audience: z.string().optional(),
                    about: z.array(z.string()).default([]),
                    featuresTitle: z.string().default("Qué hace"),
                    features: z.array(z.object({ title: z.string(), text: z.string() })).default([]),
                    blocks: z.array(block).default([]),
                    license: z.string().optional(),
                    // Aviso de estado en la cabecera de la página (p. ej. "Experimental").
                    stage: z.string().optional(),
                    links: z.array(link).default([]),
                    sources: z.array(z.object({ label: z.string(), href: z.string() })).default([]),
                })
                .optional(),
        }),
});

export const collections = { projects };
