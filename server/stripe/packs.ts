/**
 * Precios de los TBC. Los usan la página /perfil y el servidor: este es el único sitio donde cambiarlos.
 * La cantidad libre va a 1 TBC = 0,01 €; los packs cuestan lo mismo y traen TBC de regalo.
 */
export interface Pack {
    id: string;
    euros: number;
    tbc: number;
}

export const TBC_PER_EURO = 100;

export const PACKS: readonly Pack[] = [
    { id: "5", euros: 5, tbc: 525 },
    { id: "10", euros: 10, tbc: 1075 },
    { id: "20", euros: 20, tbc: 2200 },
];

/** Cantidad libre, en euros enteros. Por debajo, la comisión de Stripe se come demasiado. */
export const MIN_EUROS = 2;
export const MAX_EUROS = 100;

export interface Quote {
    cents: number;
    tbc: number;
}

/** Lo que cuesta y lo que da una petición `{pack}` o `{euros}`; null si no es válida. El precio nunca viene del navegador. */
export function quote(input: unknown): Quote | null {
    if (typeof input !== "object" || input === null) return null;
    const { pack, euros } = input as Record<string, unknown>;
    if (pack !== undefined) {
        const p = euros === undefined ? PACKS.find((x) => x.id === pack) : undefined;
        return p ? { cents: p.euros * 100, tbc: p.tbc } : null;
    }
    if (typeof euros !== "number" || !Number.isInteger(euros) || euros < MIN_EUROS || euros > MAX_EUROS) return null;
    return { cents: euros * 100, tbc: euros * TBC_PER_EURO };
}
