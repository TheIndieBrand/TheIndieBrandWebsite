// community levels, used by the server, /perfil and /niveles
// going from level n to the next one takes n * 100 xp, so each one costs more
export interface Badge {
    id: string;
    name: string;
    // first level that has it
    from: number;
}

export const BADGES: readonly Badge[] = [
    { id: "semilla", name: "Semilla", from: 1 },
    { id: "grano", name: "Grano", from: 5 },
    { id: "taza", name: "Taza", from: 10 },
    { id: "barista", name: "Barista", from: 15 },
    { id: "casa", name: "De la casa", from: 20 },
    { id: "reserva", name: "Reserva", from: 25 },
    { id: "eterna", name: "Taza eterna", from: 30 },
];

export const LEVEL_NAMES: readonly string[] = [
    "Semilla", "Brote", "Flor de café", "Cereza",
    "Grano verde", "Grano tostado", "Molienda", "Filtro", "Primera gota",
    "Taza llena", "Solo", "Cortado", "Con leche", "Capuchino",
    "Tras la barra", "Barista", "Arte latte", "Catador", "Maestro tostador",
    "Habitual", "Mesa reservada", "De la casa", "Anfitrión", "Llave del local",
    "Cosecha propia", "Origen único", "Edición limitada", "Mezcla secreta", "Gran reserva",
    "Taza eterna",
];

export const MAX_LEVEL = LEVEL_NAMES.length;
export const XP_STEP = 100;

// total xp needed to be at `level`
export const xpAt = (level: number) => (XP_STEP / 2) * level * (level - 1);

export interface Level {
    level: number;
    name: string;
    badge: Badge;
    xp: number;
    levelXp: number;
    // null at the last level
    nextXp: number | null;
}

export const badgeOf = (level: number): Badge => BADGES.findLast((b) => b.from <= level)!;

export function levelOf(xp: number): Level {
    let level = 1;
    while (level < MAX_LEVEL && xpAt(level + 1) <= xp) level++;
    return {
        level,
        name: LEVEL_NAMES[level - 1]!,
        badge: badgeOf(level),
        xp,
        levelXp: xpAt(level),
        nextXp: level < MAX_LEVEL ? xpAt(level + 1) : null,
    };
}
