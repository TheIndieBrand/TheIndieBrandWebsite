// community badges as standalone svgs: one shape and colour per tier, with more detail the higher it is
import { BADGES } from "../server/tbc/levels";

const MUG = `<path d="M20 25h20v13a6 6 0 0 1-6 6h-8a6 6 0 0 1-6-6z"/><path d="M40 28h2.5a4.5 4.5 0 0 1 0 9H40" fill="none" stroke="#fff" stroke-width="3"/>`;
const HEXAGON = "M32 3 57 17.500V46.500L32 61 7 46.500V17.500z";
const SHIELD = "M32 3 57 11V33C57 46 46 56 32 61 18 56 7 46 7 33V11z";
// a circle with a wavy edge
const scallop = (points: number, r = 28, depth = 2.4) =>
    `M${Array.from({ length: 120 }, (_, i) => {
        const a = (i / 120) * 2 * Math.PI;
        const d = r + depth * Math.cos(points * a);
        return `${(32 + d * Math.sin(a)).toFixed(2)} ${(32 - d * Math.cos(a)).toFixed(2)}`;
    }).join("L")}z`;
const star = (cx: number, cy: number, r: number) =>
    `<path d="M${Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * 2 * Math.PI;
        const d = i % 2 ? r * 0.45 : r;
        return `${(cx + d * Math.sin(a)).toFixed(2)} ${(cy - d * Math.cos(a)).toFixed(2)}`;
    }).join("L")}z"/>`;

const DESIGNS: Record<string, { shape: string; color: string; edge: string; glyph: string }> = {
    semilla: {
        shape: scallop(1, 29, 0),
        color: "#4f7a4a",
        edge: "#8fb886",
        glyph: `<path d="M30.500 47V31h3v16z"/><path d="M31 33C20 33 16 27 16 19c10 0 15 5 15 14zM33 29c0-7 5-11 14-11 0 8-5 13-14 13z"/>`,
    },
    grano: {
        shape: scallop(1, 29, 0),
        color: "#7a5230",
        edge: "#c39a70",
        glyph: `<g transform="rotate(35 32 32)"><ellipse cx="32" cy="32" rx="11" ry="16"/><path d="M32 16c-6 6 6 11 0 16s6 10 0 16" fill="none" stroke="#7a5230" stroke-width="3"/></g>`,
    },
    taza: {
        shape: HEXAGON,
        color: "#604638",
        edge: "#c8a690",
        glyph: `${MUG}<path d="M26 21c-2-3 2-4 0-7M34 21c-2-3 2-4 0-7" fill="none" stroke="#fff" stroke-width="2.500" stroke-linecap="round"/>`,
    },
    barista: {
        shape: HEXAGON,
        color: "#a8431f",
        edge: "#f0a07e",
        glyph: `<path d="M25 16h14l-2 13H27z"/><path d="M27 31h10l4 16H23z"/><path d="M39 19h7v13" fill="none" stroke="#fff" stroke-width="3"/><path d="M30 12h4v4h-4z"/>`,
    },
    casa: {
        shape: SHIELD,
        color: "#2f5d73",
        edge: "#8dbbcf",
        glyph: `<path d="M32 14 50 29H46V46H18V29H14z"/><path d="M32 41c-5-3.500-7-6-7-8.500a3.700 3.700 0 0 1 7-1.700 3.700 3.700 0 0 1 7 1.700c0 2.500-2 5-7 8.500z" fill="#2f5d73"/>`,
    },
    reserva: {
        shape: scallop(12),
        color: "#6b2f45",
        edge: "#d991aa",
        glyph: `<g transform="translate(0 4)">${MUG}</g>${star(32, 16, 6)}${star(19.500, 19, 4)}${star(44.500, 19, 4)}`,
    },
    eterna: {
        shape: scallop(16),
        color: "#9a6b06",
        edge: "#f4cf6b",
        glyph: `<g transform="translate(0 5)">${MUG}</g><path d="M20 24l-2-11 7 5 6-8 6 8 7-5-2 11z"/>`,
    },
};

export function badgeSvg(id: string): string {
    const d = DESIGNS[id];
    if (!d) throw new Error(`insignia sin dibujo: ${id}`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="${d.shape}" fill="${d.color}"/><g transform="translate(3.200 3.200) scale(.9)"><path d="${d.shape}" fill="none" stroke="${d.edge}" stroke-width="1.700"/></g><g fill="#fff">${d.glyph}</g></svg>`;
}

export const badges = BADGES.map((b) => ({ ...b, svg: badgeSvg(b.id) }));
