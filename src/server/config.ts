import path from "node:path";
import { SNOWFLAKE } from "./http.ts";

export interface StripeConfig {
    secretKey: string;
    webhookSecret: string | undefined;
    // fake stripe for tests and `bun run local`, ignored with the live key
    apiUrl?: string;
}

export interface Config {
    port: number;
    host?: string;
    distDir: string;
    siteUrl: string;
    // never taken from the request
    loginUrl: string;
    databaseUrl: string | undefined;
    amayaDownloadUrl: string | undefined;
    loginTimeoutMs: number;
    loginMaxInFlight?: number;
    discordApiUrl?: string;
    admins: ReadonlySet<string>;
    stripe?: StripeConfig;
}

function origin(value: string | undefined, fallback: string, name: string): string {
    const raw = value?.trim() || fallback;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(`${name} no es una URL válida`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error(`${name} debe empezar por http:// o https://`);
    }
    return url.origin;
}

function port(value: string | undefined): number {
    const n = Number(value?.trim() || 3000);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("PORT debe ser un número de puerto");
    return n;
}

export function parseAdmins(value: string | undefined): Set<string> {
    const ids = (value ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    for (const id of ids) if (!SNOWFLAKE.test(id)) throw new Error(`ADMIN_DISCORD_IDS: "${id}" no es un id de Discord`);
    return new Set(ids);
}

// no real charges from http://localhost, and no free TBC from test cards on the public site
export function parseStripe(env: Record<string, string | undefined>, siteUrl: string): StripeConfig | undefined {
    const secretKey = env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) return undefined;
    const mode = /^(?:sk|rk)_(test|live)_/.exec(secretKey)?.[1];
    const expected = siteUrl.startsWith("https://") ? "live" : "test";
    if (mode !== expected) {
        console.warn(`[stripe] Compra desactivada: en ${siteUrl} hace falta una clave sk_${expected}_…`);
        return undefined;
    }
    const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || undefined;
    if (mode === "live" && !webhookSecret) {
        console.warn("[stripe] Compra desactivada: falta STRIPE_WEBHOOK_SECRET.");
        return undefined;
    }
    const apiUrl = mode === "test" ? env.STRIPE_API_URL?.trim() || undefined : undefined;
    return { secretKey, webhookSecret, apiUrl };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
    const siteUrl = origin(env.SITE_URL, "https://theindiebrand.es", "SITE_URL");
    return {
        port: port(env.PORT),
        host: env.HOST?.trim() || undefined,
        distDir: path.resolve(import.meta.dir, "..", "..", "dist"),
        siteUrl,
        loginUrl: origin(env.LOGIN_URL, "https://login.theindiebrand.es", "LOGIN_URL"),
        databaseUrl: env.DATABASE_URL?.trim() || undefined,
        amayaDownloadUrl: env.AMAYA_DOWNLOAD_URL?.trim() || undefined,
        loginTimeoutMs: 3000,
        admins: parseAdmins(env.ADMIN_DISCORD_IDS),
        stripe: parseStripe(env, siteUrl),
    };
}
