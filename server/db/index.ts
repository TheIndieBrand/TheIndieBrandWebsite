/**
 * Acceso a PostgreSQL. Se importa de forma perezosa en la primera petición que
 * lo necesita, y toda la web comparte el mismo pool (server/app.ts).
 */
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { tbcTransactions, users } from "./schema.ts";

export interface UserRow {
    discordId: string;
    tbc: number;
    createdAt: Date;
}

/** Cada cuánto se refresca last_seen_at como mucho. */
const LAST_SEEN_RESOLUTION = sql`interval '1 hour'`;

export interface TbcChange {
    /** Saldo del usuario tras el movimiento. */
    balance: number;
    /** false si `reference` ya estaba aplicada: no se cambia nada y se devuelve el saldo actual. */
    applied: boolean;
}

export class TbcError extends Error {
    constructor(
        readonly code: "invalid" | "unknown_user" | "insufficient" | "conflict",
        message: string,
    ) {
        super(message);
    }
}

export function createDb(url: string) {
    const client = new SQL({
        url,
        max: 4, // consultas cortas: /api/me, la API de TBC y el panel comparten este pool
        idleTimeout: 30, // segundos: cierra las conexiones ociosas y libera memoria en ambos lados
        connectionTimeout: 3,
        maxLifetime: 60 * 30,
    });
    const db = drizzle({ client });
    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

    /**
     * Alta idempotente en una sola consulta. El INSERT ... ON CONFLICT solo
     * escribe cuando el usuario es nuevo o su last_seen_at tiene más de una hora;
     * si no escribe, RETURNING no devuelve nada y la segunda rama del UNION lee la
     * fila existente.
     */
    async function upsertUser(discordId: string): Promise<UserRow> {
        for (let attempt = 0; attempt < 2; attempt++) {
            const rows = await db.execute<{ discord_id: string; tbc: string | number; created_at: Date | string }>(sql`
                with up as (
                    insert into ${users} (discord_id) values (${discordId})
                    on conflict (discord_id) do update set last_seen_at = now()
                        where ${users}.last_seen_at < now() - ${LAST_SEEN_RESOLUTION}
                    returning discord_id, tbc, created_at
                )
                select discord_id, tbc, created_at from up
                union all
                select discord_id, tbc, created_at from ${users}
                    where discord_id = ${discordId} and not exists (select 1 from up)
            `);
            const row = rows[0];
            // Sin filas solo pasa si otra petición dio de alta al mismo usuario a la vez
            // (la fila nueva no es visible en la instantánea de esta consulta): se reintenta.
            if (row) {
                return {
                    discordId: row.discord_id,
                    tbc: Number(row.tbc),
                    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
                };
            }
        }
        throw new Error("upsert sin resultado");
    }

    /**
     * Suma o resta TBC a un usuario y anota el movimiento, todo en una transacción.
     * - `delta` es un entero distinto de cero; no se puede dejar el saldo por debajo de 0.
     * - Con `reference`, aplicar dos veces lo mismo no hace nada (idempotente por usuario).
     * - El saldo se bloquea con FOR UPDATE: dos movimientos simultáneos no se pisan.
     * - Si `reference` ya existe con otra cantidad, es un error ("conflict"): no se trata como repetición.
     * - `actor` dice quién lo hace (`svc:<id>`, `admin:<id de Discord>` o `stripe`).
     * - Con `createUser`, un usuario que nunca entró en la web se da de alta (solo para abonos y ajustes).
     * La llaman la API para servicios y el panel (server/tbc); las compras usan recordPurchase y settlePurchase.
     */
    async function applyTbc(
        discordId: string,
        delta: number,
        reason: string,
        reference?: string,
        opts: { actor?: string; createUser?: boolean } = {},
    ): Promise<TbcChange> {
        if (!Number.isSafeInteger(delta) || delta === 0) throw new TbcError("invalid", "delta debe ser un entero distinto de cero");
        if (reason.length < 1 || reason.length > 64) throw new TbcError("invalid", "motivo inválido");
        if (reference !== undefined && (reference.length < 1 || reference.length > 128)) throw new TbcError("invalid", "referencia inválida");
        if (opts.actor !== undefined && (opts.actor.length < 1 || opts.actor.length > 64)) throw new TbcError("invalid", "actor inválido");
        return db.transaction((tx) => applyIn(tx, discordId, delta, reason, reference, opts));
    }

    /** El movimiento en sí, dentro de una transacción ya abierta. */
    async function applyIn(
        tx: Tx,
        discordId: string,
        delta: number,
        reason: string,
        reference: string | undefined,
        opts: { actor?: string; createUser?: boolean },
    ): Promise<TbcChange> {
        if (opts.createUser) {
            // SQL a mano: Drizzle escribiría todas las columnas (con DEFAULT) y el usuario de la web solo puede insertar discord_id.
            await tx.execute(sql`insert into ${users} (discord_id) values (${discordId}) on conflict (discord_id) do nothing`);
        }
        const [row] = await tx
            .select({ tbc: users.tbc })
            .from(users)
            .where(sql`${users.discordId} = ${discordId}`)
            .for("update");
        if (!row) throw new TbcError("unknown_user", "el usuario no existe");
        if (reference !== undefined) {
            const [dup] = await tx
                .select({ delta: tbcTransactions.delta })
                .from(tbcTransactions)
                .where(sql`${tbcTransactions.discordId} = ${discordId} and ${tbcTransactions.reference} = ${reference}`);
            if (dup) {
                if (Number(dup.delta) !== delta) throw new TbcError("conflict", "esa referencia ya se usó con otra cantidad");
                return { balance: Number(row.tbc), applied: false };
            }
        }
        const balance = Number(row.tbc) + delta;
        if (!Number.isSafeInteger(balance)) throw new TbcError("invalid", "saldo fuera de rango");
        if (balance < 0) throw new TbcError("insufficient", "saldo insuficiente");
        await tx.update(users).set({ tbc: balance, updatedAt: sql`now()` }).where(sql`${users.discordId} = ${discordId}`);
        await tx
            .insert(tbcTransactions)
            .values({ discordId, delta, balanceAfter: balance, reason, reference: reference ?? null, actor: opts.actor ?? null });
        return { balance, applied: true };
    }

    /** Guarda una compra pagada y abona sus TBC. Si ya estaba guardada no hace nada. */
    async function recordPurchase(p: { sessionId: string; paymentIntent: string; discordId: string; cents: number; tbc: number }): Promise<void> {
        await db.transaction(async (tx) => {
            await tx.execute(sql`insert into ${users} (discord_id) values (${p.discordId}) on conflict (discord_id) do nothing`);
            // Un turno por usuario: dos confirmaciones a la vez de la misma compra chocarían en el índice de payment_intent.
            await tx.execute(sql`select 1 from ${users} where discord_id = ${p.discordId} for update`);
            const rows = await tx.execute(sql`
                insert into purchases (session_id, payment_intent, discord_id, cents, tbc)
                values (${p.sessionId}, ${p.paymentIntent}, ${p.discordId}, ${p.cents}, ${p.tbc})
                on conflict (session_id) do nothing returning session_id`);
            if (rows.length === 0) return;
            await applyIn(tx, p.discordId, p.tbc, "compra de TBC", `stripe:${p.sessionId}`, { actor: "stripe" });
        });
    }

    /**
     * Ajusta los TBC retirados de una compra a la parte devuelta (de 0 a 1). Se puede repetir: solo
     * mueve la diferencia. Como el saldo no baja de 0, retira lo que haya. false = esa compra no existe.
     */
    async function settlePurchase(paymentIntent: string, share: number): Promise<boolean> {
        return db.transaction(async (tx) => {
            const [p] = await tx.execute<Record<string, any>>(sql`
                select discord_id, tbc, recovered from purchases where payment_intent = ${paymentIntent} for update`);
            if (!p) return false;
            const recovered = Number(p.recovered);
            const target = Math.min(Number(p.tbc), Math.max(0, Math.floor(Number(p.tbc) * share)));
            let change = target - recovered; // > 0: retirar; < 0: devolver
            if (change > 0) {
                const [u] = await tx.execute<Record<string, any>>(sql`select tbc from ${users} where discord_id = ${p.discord_id} for update`);
                change = Math.min(change, Number(u!.tbc));
            }
            if (change !== 0) {
                const reason = change > 0 ? "devolución de una compra" : "compra restituida";
                await applyIn(tx, p.discord_id, -change, reason, `stripe:${paymentIntent}:${crypto.randomUUID()}`, { actor: "stripe" });
            }
            await tx.execute(sql`update purchases set to_recover = ${target}, recovered = ${recovered + change} where payment_intent = ${paymentIntent}`);
            return true;
        });
    }

    return {
        db,
        upsertUser,
        applyTbc,
        recordPurchase,
        settlePurchase,
        close: () => client.close(),
    };
}

export type Db = ReturnType<typeof createDb>;
