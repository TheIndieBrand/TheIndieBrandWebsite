// session with loginserver
import type { Config } from "./config.ts";
import type { Db } from "./db/index.ts";
import { privateJson, SNOWFLAKE } from "./http.ts";

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 4096;
const AVATAR_HOST = "cdn.discordapp.com";
const MAX_ME_BODY = 16 * 1024;

const CACHE_MAX = 256;
const CACHE_TTL_MS = 60_000;

// tokens that loginserver rejected
const NEGATIVE_MAX = 1024;
const NEGATIVE_TTL_MS = 10_000;

// max simultaneous requests to loginserver, above that it's an immediate 503
export const LOGIN_MAX_IN_FLIGHT = 32;
const DB_TIMEOUT_MS = 5_000;

export interface Identity {
    id: string;
    name: string;
    avatarUrl: string | null;
}

export function sessionToken(cookieHeader: string | null): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1 || part.slice(0, eq).trim() !== "session") continue;
        let value = part.slice(eq + 1).trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
        if (value.length === 0 || value.length > MAX_TOKEN_LENGTH || !JWT_SHAPE.test(value)) return null;
        return value;
    }
    return null;
}

export class UpstreamError extends Error {}
export class BusyError extends Error {}

function tokenKey(token: string): string {
    return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

class TtlCache<T> {
    private map = new Map<string, { value: T; expires: number }>();

    constructor(
        private readonly max: number,
        private readonly ttlMs: number,
    ) {}

    get(key: string): T | null {
        const hit = this.map.get(key);
        if (!hit) return null;
        if (hit.expires <= Date.now()) {
            this.map.delete(key);
            return null;
        }
        return hit.value;
    }

    set(key: string, value: T) {
        this.map.delete(key);
        if (this.map.size >= this.max) {
            const now = Date.now();
            for (const [k, v] of this.map) if (v.expires <= now) this.map.delete(k);
            // still full: drop the oldest one, maps keep insertion order
            while (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
        }
        this.map.set(key, { value, expires: Date.now() + this.ttlMs });
    }

    delete(key: string) {
        this.map.delete(key);
    }

    get size() {
        return this.map.size;
    }
}

function avatarUrl(value: string): string | null {
    if (value.length > 512) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.hostname !== AVATAR_HOST || url.port || url.username || url.password) return null;
    return url.href;
}

function parseIdentity(body: unknown): Identity | null {
    if (typeof body !== "object" || body === null) return null;
    const { id, name, avatar_url } = body as Record<string, unknown>;
    if (typeof id !== "string" || !SNOWFLAKE.test(id)) return null;
    if (typeof name !== "string" || name.length === 0 || name.length > 200) return null;
    if (avatar_url === null || avatar_url === undefined) return { id, name, avatarUrl: null };
    const avatar = typeof avatar_url === "string" ? avatarUrl(avatar_url) : null;
    return avatar ? { id, name, avatarUrl: avatar } : null;
}

async function readLimited(res: Response, max: number): Promise<string> {
    if (Number(res.headers.get("content-length") ?? 0) > max) {
        await res.body?.cancel();
        throw new Error("respuesta demasiado grande");
    }
    if (!res.body) return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            await reader.cancel();
            throw new Error("respuesta demasiado grande");
        }
        chunks.push(value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: Timer;
    return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("tiempo agotado")), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

export function createAuth(config: Config, getDb: () => Promise<Db>) {
    const cache = new TtlCache<Identity>(CACHE_MAX, CACHE_TTL_MS);
    const rejected = new TtlCache<true>(NEGATIVE_MAX, NEGATIVE_TTL_MS);
    // identical requests in flight share one call
    const pending = new Map<string, Promise<Identity | null>>();
    const maxInFlight = config.loginMaxInFlight ?? LOGIN_MAX_IN_FLIGHT;

    // every different jwt-shaped cookie costs a request, so they are cached and capped
    function fetchIdentity(token: string): Promise<Identity | null> {
        const key = tokenKey(token);
        const cached = cache.get(key);
        if (cached) return Promise.resolve(cached);
        if (rejected.get(key)) return Promise.resolve(null);
        const inFlight = pending.get(key);
        if (inFlight) return inFlight;
        if (pending.size >= maxInFlight) return Promise.reject(new BusyError("demasiadas consultas simultáneas"));

        const p = askLoginServer(token).then((identity) => {
            if (identity) cache.set(key, identity);
            else rejected.set(key, true);
            return identity;
        });
        pending.set(key, p);
        const done = () => pending.delete(key);
        p.then(done, done);
        return p;
    }

    async function askLoginServer(token: string): Promise<Identity | null> {
        let res: Response;
        try {
            res = await fetch(`${config.loginUrl}/me`, {
                headers: { cookie: `session=${token}`, accept: "application/json" },
                redirect: "manual",
                signal: AbortSignal.timeout(config.loginTimeoutMs),
            });
        } catch (e) {
            throw new UpstreamError((e as Error)?.name ?? "fetch");
        }
        if (res.status === 401) {
            await res.body?.cancel();
            return null;
        }
        if (res.status !== 200) {
            await res.body?.cancel();
            throw new UpstreamError(`estado ${res.status}`);
        }
        let identity: Identity | null;
        try {
            const text = await withTimeout(readLimited(res, MAX_ME_BODY), config.loginTimeoutMs);
            identity = parseIdentity(JSON.parse(text));
        } catch (e) {
            // only the error type: a JSON.parse message can quote the body
            const err = e as Error;
            throw new UpstreamError(err?.message === "respuesta demasiado grande" ? err.message : `respuesta inválida (${err?.name ?? "error"})`);
        }
        if (!identity) throw new UpstreamError("respuesta con forma inesperada");
        return identity;
    }

    async function identify(req: Request): Promise<Identity | null> {
        const token = sessionToken(req.headers.get("cookie"));
        return token ? fetchIdentity(token) : null;
    }

    function loginError(e: unknown): Response {
        if (e instanceof BusyError) return privateJson(503, { error: "servicio de inicio de sesión ocupado" }, { "Retry-After": "2" });
        return privateJson(502, { error: "servicio de inicio de sesión no disponible" });
    }

    // identity of the request, or the error response to send back
    async function requireIdentity(req: Request): Promise<Identity | Response> {
        try {
            return (await identify(req)) ?? privateJson(401, { error: "no autenticado" });
        } catch (e) {
            return loginError(e);
        }
    }

    async function me(req: Request): Promise<Response> {
        let identity: Identity | null;
        try {
            identity = await identify(req);
        } catch (e) {
            // never log the token or the cookie
            if (!(e instanceof BusyError)) console.error(`[auth] LoginServer no disponible: ${(e as Error).message}`);
            return loginError(e);
        }
        if (!identity) return privateJson(401, { error: "no autenticado" });

        try {
            const db = await getDb();
            const user = await withTimeout(db.upsertUser(identity.id), DB_TIMEOUT_MS);
            return privateJson(200, {
                id: identity.id,
                name: identity.name,
                avatarUrl: identity.avatarUrl,
                tbc: user.tbc,
                createdAt: user.createdAt.toISOString(),
            });
        } catch (e) {
            // drizzle's message includes the query and its parameters, only log the postgres error
            type DbError = { code?: string; errno?: string; name?: string; message?: string; cause?: unknown };
            const outer = e as DbError;
            const err = (outer.cause ?? outer) as DbError;
            const detail = !config.databaseUrl
                ? "sin DATABASE_URL"
                : String(err.message ?? "").split("\n")[0]!.replace(/\/\/[^@\s/]*@/g, "//***@").slice(0, 200);
            console.error(`[db] ${err.code ?? err.errno ?? err.name ?? "error"}: ${detail}`);
            return privateJson(503, { error: "base de datos no disponible" });
        }
    }

    function redirect(location: string): Response {
        return new Response(null, {
            status: 302,
            headers: { Location: location, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
        });
    }

    // forget the cached identity, or /api/me would keep answering 200
    function logout(req: Request): Response {
        const token = sessionToken(req.headers.get("cookie"));
        if (token) cache.delete(tokenKey(token));
        return redirect(`${config.loginUrl}/logout?redirect=${encodeURIComponent(`${config.siteUrl}/`)}`);
    }

    return {
        me,
        identify,
        requireIdentity,
        // only a plan id or a gift code is accepted, never a path, so it can't be used to send people elsewhere
        login: (plan: string | null = null, gift: string | null = null) => {
            const back = plan && /^[a-z0-9-]{1,48}$/.test(plan) ? `/suscribirse/?plan=${plan}` : gift && /^[A-Za-z0-9_-]{22}$/.test(gift) ? `/gift/${gift}` : "/perfil";
            return redirect(`${config.loginUrl}/login?redirect=${encodeURIComponent(`${config.siteUrl}${back}`)}`);
        },
        logout,
        cacheSize: () => cache.size,
    };
}
