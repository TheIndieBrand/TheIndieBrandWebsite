import { expect, test } from "bun:test";
import { seasonOf, SEASONS } from "../src/server/tbc/seasons.ts";

test("cada época empieza y acaba su día, en hora de Madrid", () => {
    const at = (s: string) => seasonOf(new Date(`${s}T12:00:00Z`));
    const expected: Record<string, string> = {
        "2026-12-24": "navidad", "2026-12-31": "ano-nuevo", "2027-01-01": "ano-nuevo", "2027-01-06": "navidad", "2027-01-07": "invierno",
        "2027-02-07": "san-valentin", "2027-02-14": "san-valentin", "2027-02-15": "invierno", "2027-03-20": "primavera", "2027-06-21": "verano",
        "2027-09-22": "otono", "2027-10-24": "halloween", "2027-11-01": "halloween", "2027-11-02": "otono", "2027-12-01": "navidad",
    };
    for (const [d, s] of Object.entries(expected)) expect([d, at(d)]).toEqual([d, s]);
    // it is already the 31st in Madrid
    expect(seasonOf(new Date("2026-12-30T23:30:00Z"))).toBe("ano-nuevo");
    expect(new Set(Array.from({ length: 366 }, (_, i) => seasonOf(new Date(Date.UTC(2028, 0, i + 1, 12))))).size).toBe(SEASONS.length);
});
