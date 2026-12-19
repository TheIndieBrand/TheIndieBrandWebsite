// Datos públicos del servidor de Discord (nombre, icono y contadores) a partir de la invitación.
// Se piden desde el servidor y se cachean: el navegador del visitante no llama a la API de Discord.
import { site } from "../src/data/site.ts";

const INVITE = site.discord.slice(site.discord.lastIndexOf("/") + 1);
const TTL_MS = 5 * 60_000;
const RETRY_MS = 30_000;
// La primera conexión (DNS + TLS) a veces pasa de 3 s; la tarjeta pide esto aparte, así que esperar más no frena la página.
const TIMEOUT_MS = 8_000;

export interface DiscordInfo {
    name: string;
    /** Si el icono es animado, URL del GIF; la imagen fija es la misma acabada en .png. */
    iconUrl: string | null;
    online: number;
    members: number;
}

function parse(body: any): DiscordInfo | null {
    const guild = body?.guild;
    const members = body?.approximate_member_count;
    const online = body?.approximate_presence_count;
    if (typeof guild?.name !== "string" || !Number.isInteger(members) || !Number.isInteger(online)) return null;
    const { id, icon } = guild;
    const iconUrl =
        typeof id === "string" && /^\d{17,20}$/.test(id) && typeof icon === "string" && /^(a_)?[0-9a-f]{32}$/.test(icon)
            ? `https://cdn.discordapp.com/icons/${id}/${icon}.${icon.startsWith("a_") ? "gif" : "png"}?size=128`
            : null;
    return { name: guild.name.slice(0, 100), iconUrl, online, members };
}

export function createDiscord(apiUrl = "https://discord.com/api/v10") {
    let value: DiscordInfo | null = null;
    let nextTry = 0;
    let pending: Promise<void> | null = null;

    async function refresh() {
        let fresh: DiscordInfo | null = null;
        try {
            const res = await fetch(`${apiUrl}/invites/${INVITE}?with_counts=true`, {
                redirect: "error",
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (res.ok) fresh = parse(await res.json());
            else await res.body?.cancel();
        } catch {
            // Sin red o respuesta rara: se conserva el último dato bueno.
        }
        if (fresh) value = fresh;
        nextTry = Date.now() + (fresh ? TTL_MS : RETRY_MS);
    }

    /** Último dato conocido, o null si todavía no se ha podido obtener ninguno. */
    return async function info(): Promise<DiscordInfo | null> {
        if (Date.now() >= nextTry) {
            pending ??= refresh().finally(() => (pending = null));
            await pending;
        }
        return value;
    };
}
