import { describe, expect, test } from "bun:test";
import { createDiscord } from "../src/server/discord.ts";

const body = {
    guild: { id: "1031230207606149191", name: "DisChord", icon: "a_335f14b323cf45590bc7348764229d80" },
    approximate_member_count: 298,
    approximate_presence_count: 30,
};

function fake(respond: () => Response) {
    let hits = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (hits++, respond()) });
    return { url: `http://127.0.0.1:${server.port}`, hits: () => hits, stop: () => server.stop(true) };
}

describe("datos de Discord", () => {
    test("devuelve contadores e icono y cachea la respuesta", async () => {
        const f = fake(() => Response.json(body));
        const info = createDiscord(f.url);
        const [a, b] = await Promise.all([info(), info()]);
        await info();
        expect(a).toEqual({
            name: "DisChord",
            iconUrl: "https://cdn.discordapp.com/icons/1031230207606149191/a_335f14b323cf45590bc7348764229d80.gif?size=128",
            online: 30,
            members: 298,
        });
        expect(b).toEqual(a);
        expect(f.hits()).toBe(1);
        f.stop();
    });

    test("si Discord falla devuelve null y no insiste enseguida", async () => {
        const f = fake(() => new Response("límite", { status: 429 }));
        const info = createDiscord(f.url);
        expect(await info()).toBeNull();
        expect(await info()).toBeNull();
        expect(f.hits()).toBe(1);
        f.stop();
    });
});
