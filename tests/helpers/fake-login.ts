// fake LoginServer, only for tests and `bun run local`. the token in the `session` cookie picks the answer
export const USERS = {
    ok: { id: "123456789012345678", name: "Ether", avatar_url: "https://cdn.discordapp.com/avatars/123456789012345678/abc.png" },
    ok2: { id: "876543210987654321", name: "Otra", avatar_url: "https://cdn.discordapp.com/avatars/876543210987654321/def.png" },
    noavatar: { id: "11111111111111111", name: "Sin avatar", avatar_url: null },
    badid: { id: "1; drop table users", name: "Malo", avatar_url: null },
    badavatar: { id: "22222222222222222", name: "Raro", avatar_url: "https://evil.example/a.png" },
} as const;

export const AVATARS: Record<string, string> = {
    "avatar-userinfo": "https://cdn.discordapp.com@evil.example/a.png",
    "avatar-sufijo": "https://cdn.discordapp.com.evil.example/a.png",
    "avatar-puerto": "https://cdn.discordapp.com:8443/a.png",
    "avatar-http": "http://cdn.discordapp.com/a.png",
    "avatar-js": "javascript:alert(1)//https://cdn.discordapp.com/",
};

export const AVATAR_RARO = 'https://cdn.discordapp.com/avatars/1/a b"c.png';

export function tokenFor(kind: string): string {
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    return `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ kind }))}.${b64("firma-falsa")}`;
}

function kindOf(cookie: string | null): string | null {
    const m = /(?:^|;\s*)session=([^;]+)/.exec(cookie ?? "");
    if (!m) return null;
    try {
        return JSON.parse(Buffer.from(m[1]!.split(".")[1]!, "base64url").toString()).kind;
    } catch {
        return null;
    }
}

export interface FakeLogin {
    url: string;
    requests: Request[];
    revoke(token: string): void;
    unrevoke(token: string): void;
    stop(): void;
}

export function startFakeLogin(port = 0): FakeLogin {
    const requests: Request[] = [];
    const revoked = new Set<string>();
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port,
        async fetch(req) {
            const url = new URL(req.url);
            if (url.pathname === "/login" || url.pathname === "/logout") {
                // cookies ignore ports, so the one from localhost:3001 also reaches localhost:3000
                const back = url.searchParams.get("redirect") ?? "";
                if (!back.startsWith("http://localhost:")) return new Response("redirect no permitido", { status: 400 });
                const cookie = url.pathname === "/login" ? `session=${tokenFor("ok")}` : "session=; Max-Age=0";
                return new Response(null, { status: 302, headers: { Location: back, "Set-Cookie": `${cookie}; Path=/; HttpOnly; SameSite=Lax` } });
            }
            if (url.pathname !== "/me") return new Response("no encontrado", { status: 404 });
            requests.push(req);
            const cookie = req.headers.get("cookie") ?? "";
            if ([...revoked].some((t) => cookie.includes(t))) return new Response("no autenticado", { status: 401 });
            const kind = kindOf(cookie);
            if (kind === "pausa" || kind?.startsWith("pausa-")) {
                await Bun.sleep(200);
                if (kind === "pausa") return Response.json(USERS.ok);
                return new Response("no autenticado", { status: 401 });
            }
            if (kind === "grande") {
                const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
                // never closes: reading it all only ends on timeout
                const body = new ReadableStream({
                    pull(c) {
                        c.enqueue(chunk);
                    },
                });
                return new Response(body, { headers: { "content-type": "application/json" } });
            }
            if (kind === "avatar-raro") return Response.json({ id: "22222222222222223", name: "Raro", avatar_url: AVATAR_RARO });
            if (kind && kind in AVATARS) return Response.json({ id: "22222222222222222", name: "Raro", avatar_url: AVATARS[kind] });
            if (kind && kind in USERS) return Response.json(USERS[kind as keyof typeof USERS]);
            if (kind === "error") return new Response("error interno", { status: 500 });
            if (kind === "redirect") return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:1/" } });
            if (kind === "slow") {
                await Bun.sleep(5000);
                return Response.json(USERS.ok);
            }
            return new Response("no autenticado", { status: 401 });
        },
    });
    return {
        url: `http://127.0.0.1:${server.port}`,
        requests,
        revoke: (token) => revoked.add(token),
        unrevoke: (token) => revoked.delete(token),
        stop: () => server.stop(true),
    };
}

// `bun tests/helpers/fake-login.ts` runs it on 3001 to try by hand
if (import.meta.main) {
    const f = startFakeLogin(Number(process.env.PORT ?? 3001));
    console.log(`LoginServer falso en ${f.url} (token de prueba: ${tokenFor("ok")})`);
}
