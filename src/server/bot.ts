// the discord bot. it only sends messages, so it needs no gateway connection nor process of its own
import type { BotConfig } from "./config.ts";
import type { Notice, NoticeKind, Notices } from "./db/notices.ts";

const TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 5;
const WAIT_MS = 10 * 60_000;
// closed DMs or bot blocked, and no server in common
const UNREACHABLE = new Set([50007, 50278]);
const LINK: Record<NoticeKind, string> = { renewal: "/perfil/#comprar", paused: "/perfil/#suscripciones", level: "/perfil/" };

type Outcome = "sent" | "blocked" | "failed" | "retry" | { waitMs: number };

export function createBot(config: BotConfig, siteUrl: string) {
    const api = config.apiUrl ?? "https://discord.com/api/v10";
    let running = false;
    let pausedUntil = 0;

    async function call(path: string, body: unknown): Promise<{ data: any; problem: Outcome | null }> {
        let res: Response;
        let data: any;
        try {
            res = await fetch(`${api}${path}`, {
                method: "POST",
                redirect: "error",
                signal: AbortSignal.timeout(TIMEOUT_MS),
                headers: {
                    Authorization: `Bot ${config.token}`,
                    "Content-Type": "application/json",
                    "User-Agent": "DiscordBot (https://theindiebrand.es, 1.0)",
                },
                body: JSON.stringify(body),
            });
            data = await res.json().catch(() => null);
        } catch {
            return { data: null, problem: "retry" };
        }
        if (res.ok) return { data, problem: null };
        if (UNREACHABLE.has(data?.code)) return { data, problem: "blocked" };
        if (res.status === 429) {
            const seconds = Number(data?.retry_after ?? res.headers.get("retry-after"));
            return { data, problem: { waitMs: seconds > 0 ? Math.ceil(seconds * 1000) : WAIT_MS } };
        }
        if (res.status >= 500) return { data, problem: "retry" };
        console.error(`[bot] Discord respondió ${res.status}${Number.isInteger(data?.code) ? ` (${data.code})` : ""}`);
        // wrong token, or too many new conversations: stop for a while
        if (res.status === 401 || data?.code === 40003) return { data, problem: { waitMs: WAIT_MS } };
        return { data, problem: "failed" };
    }

    async function send(n: Notice): Promise<Outcome> {
        const dm = await call("/users/@me/channels", { recipient_id: n.discordId });
        if (dm.problem) return dm.problem;
        if (!/^[0-9]{17,20}$/.test(String(dm.data?.id))) return "retry";
        const message = await call(`/channels/${dm.data.id}/messages`, {
            content: `${n.text}\n${siteUrl}${LINK[n.kind]}`,
            allowed_mentions: { parse: [] },
            // no link preview
            flags: 4,
            // discord ignores a repeated one, in case we don't get its answer
            nonce: `tib-${n.id}`,
            enforce_nonce: true,
        });
        return message.problem ?? "sent";
    }

    // one at a time, until there are none left or discord asks to wait
    return async function sendNotices(notices: Notices): Promise<void> {
        if (running || Date.now() < pausedUntil) return;
        running = true;
        try {
            for (let n = await notices.take(); n; n = await notices.take()) {
                const outcome = await send(n);
                if (typeof outcome === "object") {
                    pausedUntil = Date.now() + outcome.waitMs;
                    return await notices.postpone(n.id, new Date(pausedUntil));
                }
                if (outcome !== "retry") await notices.finish(n.id, outcome);
                else if (n.attempts >= MAX_ATTEMPTS) await notices.finish(n.id, "failed");
            }
        } finally {
            running = false;
        }
    };
}
