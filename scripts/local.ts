// `bun run local`: the whole site on your machine with fake login and postgres in docker (volume tib-local-pg)
// payments use stripe test mode if .env has an sk_test_ key, otherwise they are simulated. never the live key
import { SQL } from "bun";
import path from "node:path";
import { startFakeLogin, USERS } from "../tests/helpers/fake-login.ts";
import { startFakeStripe } from "../tests/helpers/fake-stripe.ts";
import { run } from "../tests/helpers/postgres.ts";
import { runMigrations } from "./migrate.ts";

const root = path.resolve(import.meta.dir, "..");
const PG = "tib-local-pg";
const PG_PORT = 54329;
const databaseUrl = `postgres://postgres@127.0.0.1:${PG_PORT}/postgres`;

async function ready(): Promise<boolean> {
    const c = new SQL({ url: databaseUrl, max: 1, connectionTimeout: 1 });
    try {
        await c`select 1`;
        return true;
    } catch {
        return false;
    } finally {
        await c.close().catch(() => {});
    }
}

async function startPg() {
    if (!Bun.which("docker")) throw new Error("Hace falta Docker para la base de datos local.");
    // it may still be running if the last run was killed
    if (await ready()) return;
    await run([
        "docker", "run", "--rm", "-d", "--name", PG,
        "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-p", `127.0.0.1:${PG_PORT}:5432`,
        "-v", `${PG}:/var/lib/postgresql/data`, "--memory", "256m",
        "postgres:15", "-c", "shared_buffers=16MB",
    ]);
    for (let i = 0; i < 100; i++) {
        if (await ready()) return;
        await Bun.sleep(200);
    }
    throw new Error("PostgreSQL no arrancó a tiempo (docker logs tib-local-pg)");
}

await startPg();
await runMigrations(databaseUrl);
const login = startFakeLogin(3001);
const testKey = /^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY?.trim() ?? "");
const stripe = testKey ? null : startFakeStripe("sk_test_simulada");

// fake discord: the messages are printed here, nobody gets them
const discord = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
        const body = (await req.json().catch(() => null)) as { content?: string } | null;
        if (body?.content) console.log(`[aviso de Discord simulado] ${body.content}`);
        return Response.json({ id: "100000000000000001" });
    },
});

const web = Bun.spawn([process.execPath, "--smol", path.join(root, "src", "server", "index.ts")], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
        ...process.env,
        PORT: "3000",
        SITE_URL: "http://localhost:3000",
        LOGIN_URL: "http://localhost:3001",
        DATABASE_URL: databaseUrl,
        ADMIN_DISCORD_IDS: USERS.ok.id,
        DISCORD_BOT_TOKEN: "simulado",
        DISCORD_BOT_API_URL: discord.url.origin,
        ...(stripe ? { STRIPE_SECRET_KEY: "sk_test_simulada", STRIPE_WEBHOOK_SECRET: "", STRIPE_API_URL: stripe.url } : {}),
    },
});
console.log(stripe ? "Compras: pago simulado (no se cobra nada)." : "Compras: modo de prueba de Stripe.");
console.log("Entra en http://localhost:3000/login y luego abre http://localhost:3000/admin");

let stopping = false;
async function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    web.kill();
    await web.exited;
    login.stop();
    await discord.stop(true);
    stripe?.stop();
    await run(["docker", "stop", PG]).catch((e) => console.error((e as Error).message));
    process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
void web.exited.then((code) => stop(code));
