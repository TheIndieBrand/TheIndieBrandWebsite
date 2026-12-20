// fetched and cached here so the visitor's browser never calls the discord api
import { site } from "../src/data/site.ts";

const INVITE = site.discord.slice(site.discord.lastIndexOf("/") + 1);
const TTL_MS = 5 * 60_000;
const RETRY_MS = 30_000;
// the first connection can take more than 3 s
const TIMEOUT_MS = 8_000;

export interface DiscordInfo {
    name: string;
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
            // keep the last good value
        }
        if (fresh) value = fresh;
        nextTry = Date.now() + (fresh ? TTL_MS : RETRY_MS);
    }

    return async function info(): Promise<DiscordInfo | null> {
        if (Date.now() >= nextTry) {
            pending ??= refresh().finally(() => (pending = null));
            await pending;
        }
        return value;
    };
}
