/**
 * LoginServer FALSO, solo para pruebas. Imita `GET /me`: según el token de la
 * cookie `session` responde 200, 401, 500 o tarda más que el timeout.
 * También tiene /login y /logout para `bun run local`: entra siempre como USERS.ok.
 * No forma parte del sitio.
 *
 * Tokens (todos con forma de JWT):
 *   tokenFor("ok")      -> 200 con un usuario válido
 *   tokenFor("ok2")     -> 200 con otro usuario
 *   tokenFor("noavatar")-> 200 con avatar_url null
 *   tokenFor("badid")   -> 200 con un id que no es snowflake
 *   tokenFor("badavatar") -> 200 con avatar fuera de cdn.discordapp.com
 *   tokenFor("error")   -> 500
 *   tokenFor("slow")    -> responde a los 5 s
 *   tokenFor("redirect")-> 302
 *   tokenFor("pausa")   -> 200 (como "ok") a los 200 ms
 *   tokenFor("pausa-*") -> 401 a los 200 ms
 *   tokenFor("grande")  -> 200 con un cuerpo troceado sin fin (sin Content-Length)
 *   tokenFor("avatar-*")-> 200 con avatares raros (ver AVATARS)
 *   revocado con revoke(token) -> 401 (como si se hubiera cerrado la sesión en el LoginServer)
 *   cualquier otro      -> 401
 */
export const USERS = {
    ok: { id: "123456789012345678", name: "Ether", avatar_url: "https://cdn.discordapp.com/avatars/123456789012345678/abc.png" },
    ok2: { id: "876543210987654321", name: "Otra", avatar_url: "https://cdn.discordapp.com/avatars/876543210987654321/def.png" },
    noavatar: { id: "11111111111111111", name: "Sin avatar", avatar_url: null },
    badid: { id: "1; drop table users", name: "Malo", avatar_url: null },
    badavatar: { id: "22222222222222222", name: "Raro", avatar_url: "https://evil.example/a.png" },
} as const;

/** avatar_url que no deben aceptarse aunque empiecen por https://cdn.discordapp.com */
export const AVATARS: Record<string, string> = {
    "avatar-userinfo": "https://cdn.discordapp.com@evil.example/a.png",
    "avatar-sufijo": "https://cdn.discordapp.com.evil.example/a.png",
    "avatar-puerto": "https://cdn.discordapp.com:8443/a.png",
    "avatar-http": "http://cdn.discordapp.com/a.png",
    "avatar-js": "javascript:alert(1)//https://cdn.discordapp.com/",
};

/** Avatar válido con caracteres que deben salir normalizados (codificados) en /api/me. */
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
    /** Peticiones recibidas en /me (cabeceras incluidas) para comprobar qué se reenvía. */
    requests: Request[];
    /** Invalida un token: a partir de ahí /me responde 401. */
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
                // La cookie no distingue puertos, así que la de localhost:3001 le llega también a localhost:3000.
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
                // No se cierra nunca: quien lo lea entero no termina hasta su timeout.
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

// `bun tests/helpers/fake-login.ts` lo levanta en el 3001 para probar a mano.
if (import.meta.main) {
    const f = startFakeLogin(Number(process.env.PORT ?? 3001));
    console.log(`LoginServer falso en ${f.url} (token de prueba: ${tokenFor("ok")})`);
}
