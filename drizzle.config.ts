import { defineConfig } from "drizzle-kit";

// `bun run db:generate` crea las migraciones SQL en drizzle/ a partir del esquema.
// No necesita conexión. Para aplicarlas: `bun run db:migrate` (scripts/migrate.ts).
export default defineConfig({
    dialect: "postgresql",
    schema: "./server/db/schema.ts",
    out: "./drizzle",
    dbCredentials: { url: process.env.DATABASE_URL ?? "" },
    strict: true,
    verbose: true,
});
