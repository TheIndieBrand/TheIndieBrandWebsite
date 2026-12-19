/**
 * PostgreSQL desechable para las pruebas: initdb en un directorio temporal,
 * puerto libre en 127.0.0.1, y se para y borra al terminar. No toca ninguna
 * otra base de datos. Si TEST_DATABASE_URL está definida se usa esa en su lugar
 * (debe ser una base de datos vacía de pruebas).
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BIN_DIRS = [process.env.PG_BIN, "/usr/lib/postgresql/16/bin", "/usr/lib/postgresql/15/bin", "/usr/lib/postgresql/17/bin"];

export interface TestPostgres {
    url: string;
    stop(): Promise<void>;
}

function freePort(): number {
    const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = s.port;
    s.stop(true);
    return port;
}

export async function run(cmd: string[]) {
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const code = await p.exited;
    if (code !== 0) throw new Error(`${path.basename(cmd[0]!)} falló: ${await new Response(p.stderr).text()}`);
}

/**
 * Alternativa con Docker y la imagen oficial postgres (solo si ya está descargada:
 * --pull never). Datos en tmpfs y --rm: al pararlo no queda nada.
 */
async function startDocker(): Promise<TestPostgres | null> {
    const image = process.env.TEST_PG_IMAGE ?? "postgres:15";
    if (!Bun.which("docker")) return null;
    const name = `tib-test-pg-${process.pid}-${Date.now()}`;
    const port = freePort();
    try {
        await run([
            "docker", "run", "--rm", "-d", "--pull", "never", "--name", name,
            "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-p", `127.0.0.1:${port}:5432`,
            "--tmpfs", "/var/lib/postgresql/data", "--memory", "256m",
            image, "-c", "shared_buffers=16MB", "-c", "fsync=off", "-c", "max_connections=60",
        ]);
    } catch {
        return null;
    }
    const stop = async () => {
        await Bun.spawn(["docker", "rm", "-f", name], { stdout: "ignore", stderr: "ignore" }).exited;
    };
    const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
    // La imagen arranca un servidor temporal solo por socket durante la inicialización;
    // cuando acepta por TCP ya es el definitivo.
    const { SQL } = await import("bun");
    for (let i = 0; i < 100; i++) {
        const c = new SQL({ url, max: 1, connectionTimeout: 1 });
        try {
            await c`select 1`;
            await c.close();
            return { url, stop };
        } catch {
            await c.close().catch(() => {});
            await Bun.sleep(200);
        }
    }
    await stop();
    throw new Error("PostgreSQL de pruebas no arrancó a tiempo");
}

export async function startPostgres(): Promise<TestPostgres | null> {
    if (process.env.TEST_DATABASE_URL) return { url: process.env.TEST_DATABASE_URL, stop: async () => {} };

    const bin = BIN_DIRS.find((d) => d && existsSync(path.join(d, "initdb")));
    if (!bin) return startDocker();

    const dir = mkdtempSync(path.join(tmpdir(), "tib-pg-"));
    const data = path.join(dir, "data");
    const port = freePort();
    try {
        await run([path.join(bin, "initdb"), "-D", data, "-U", "postgres", "-A", "trust", "--no-sync", "-E", "UTF8"]);
        await run([
            path.join(bin, "pg_ctl"), "-D", data, "-l", path.join(dir, "log"), "-w", "-o",
            `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c shared_buffers=16MB -c fsync=off -c max_connections=60`,
            "start",
        ]);
    } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
    }
    return {
        url: `postgres://postgres@127.0.0.1:${port}/postgres`,
        async stop() {
            try {
                await run([path.join(bin, "pg_ctl"), "-D", data, "-m", "immediate", "-w", "stop"]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        },
    };
}
