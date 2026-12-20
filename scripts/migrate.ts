// applies drizzle/ to DATABASE_URL. run by hand (`bun run db:migrate`), never on server start
import { SQL } from "bun";
import path from "node:path";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

export const migrationsFolder = path.resolve(import.meta.dir, "..", "drizzle");

export async function runMigrations(url: string) {
    const client = new SQL({ url, max: 1 });
    try {
        await migrate(drizzle({ client }), { migrationsFolder });
    } finally {
        await client.close();
    }
}

if (import.meta.main) {
    const url = process.env.DATABASE_URL;
    if (!url) {
        console.error("Falta DATABASE_URL.");
        process.exit(1);
    }
    await runMigrations(url);
    console.log("Migraciones aplicadas.");
}
