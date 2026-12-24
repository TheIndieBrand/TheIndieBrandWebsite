// decoration of /gift by time of year, in Madrid time
export const SEASONS = ["navidad", "ano-nuevo", "invierno", "san-valentin", "primavera", "verano", "halloween", "otono"] as const;
export type Season = (typeof SEASONS)[number];

// last day (month * 100 + day) of each stretch of the year
const YEAR: readonly [number, Season][] = [
    [101, "ano-nuevo"],
    [106, "navidad"],
    [206, "invierno"],
    [214, "san-valentin"],
    [319, "invierno"],
    [620, "primavera"],
    [921, "verano"],
    [1023, "otono"],
    [1101, "halloween"],
    [1130, "otono"],
    [1230, "navidad"],
    [1231, "ano-nuevo"],
];

export function seasonOf(date: Date): Season {
    const [month, day] = new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: "Europe/Madrid" }).format(date).split("/").map(Number);
    return YEAR.find(([last]) => month! * 100 + day! <= last)![1];
}
