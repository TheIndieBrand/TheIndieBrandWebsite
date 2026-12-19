import { describe, expect, test } from "bun:test";
import { DESCRIPTION_MAX, jsonLd, metaDescription } from "../src/lib/seo.ts";

describe("SEO", () => {
    test("una descripción corta se queda igual (sin espacios de más)", () => {
        expect(metaDescription("  Un bot  de Discord. ")).toBe("Un bot de Discord.");
    });

    test("una descripción larga se corta en frases enteras", () => {
        const a = "Primera frase con bastante texto para ocupar sitio en la descripción de la página, y con algo más para pasar del mínimo.";
        const b = "Segunda frase que ya no cabe en el límite.";
        const out = metaDescription(`${a} ${b} Tercera.`);
        expect(out).toBe(a);
        expect(out.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    });

    test("si las frases enteras dejan una descripción corta, corta por palabra", () => {
        const out = metaDescription(`Frase corta. ${"otra palabra ".repeat(20).trim()}.`);
        expect(out.startsWith("Frase corta. otra palabra")).toBe(true);
        expect(out.endsWith("…")).toBe(true);
        expect(out.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    });

    test("si ni la primera frase cabe, corta en palabra completa con puntos suspensivos", () => {
        const out = metaDescription("palabra ".repeat(40).trim() + ".");
        expect(out.endsWith("palabra…")).toBe(true);
        expect(out.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    });

    test("el JSON-LD no puede cerrar la etiqueta <script>", () => {
        const out = jsonLd([{ name: "</script><script>alert(1)</script>" }]);
        expect(out).not.toContain("<");
        expect(JSON.parse(out)["@graph"][0].name).toBe("</script><script>alert(1)</script>");
    });
});
