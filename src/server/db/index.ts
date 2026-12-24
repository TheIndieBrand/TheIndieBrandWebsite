import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { tbcTransactions, users } from "./schema.ts";
import { addXpIn, createCommunity } from "./community.ts";
import { createDiscounts } from "./discounts.ts";
import { createGifts } from "./gifts.ts";
import { createNotices } from "./notices.ts";
import { createSubscriptions } from "./subscriptions.ts";

export interface UserRow {
    discordId: string;
    tbc: number;
    createdAt: Date;
}

const LAST_SEEN_RESOLUTION = sql`interval '1 hour'`;

export interface TbcChange {
    balance: number;
    applied: boolean;
}

export class TbcError extends Error {
    constructor(
        readonly code:
            | "invalid"
            | "unknown_user"
            | "insufficient"
            | "conflict"
            | "unavailable"
            | "subscribed"
            | "price_changed"
            | "discount"
            | "gift"
            | "other_plan"
            | "already",
        message: string,
    ) {
        super(message);
    }
}

const connect = (client: SQL) => drizzle({ client });
export type Drizzle = ReturnType<typeof connect>;
export type Tx = Parameters<Parameters<Drizzle["transaction"]>[0]>[0];
export interface ApplyOptions {
    actor?: string;
    createUser?: boolean;
    // spending: also adds 1 xp per TBC
    xp?: boolean;
}
export type ApplyIn = (
    tx: Tx,
    discordId: string,
    delta: number,
    reason: string,
    reference: string | undefined,
    opts: ApplyOptions,
) => Promise<TbcChange>;

export function createDb(url: string) {
    const client = new SQL({
        url,
        max: 4,
        idleTimeout: 30,
        connectionTimeout: 3,
        maxLifetime: 60 * 30,
    });
    const db = connect(client);

    // the insert only writes for a new user or a last_seen_at older than an hour
    // otherwise the second branch of the union reads the existing row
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
            // no rows only if another request inserted the same user at the same time: retry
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

    // adds or subtracts TBC and writes the movement in one transaction, the balance never goes below 0
    // with `reference` it is idempotent per user, the same reference with another amount is a conflict
    async function applyTbc(
        discordId: string,
        delta: number,
        reason: string,
        reference?: string,
        opts: ApplyOptions = {},
    ): Promise<TbcChange> {
        if (!Number.isSafeInteger(delta) || delta === 0) throw new TbcError("invalid", "delta debe ser un entero distinto de cero");
        if (reason.length < 1 || reason.length > 64) throw new TbcError("invalid", "motivo inválido");
        if (reference !== undefined && (reference.length < 1 || reference.length > 128)) throw new TbcError("invalid", "referencia inválida");
        if (opts.actor !== undefined && (opts.actor.length < 1 || opts.actor.length > 64)) throw new TbcError("invalid", "actor inválido");
        return db.transaction((tx) => applyIn(tx, discordId, delta, reason, reference, opts));
    }

    const applyIn: ApplyIn = async (tx, discordId, delta, reason, reference, opts) => {
        if (opts.createUser) {
            // raw sql: drizzle would write every column and the web user can only insert discord_id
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
        if (opts.xp && delta < 0 && reference !== undefined) {
            await addXpIn(tx, { discordId, delta: -delta, reason, reference: `tbc:${reference}`, actor: opts.actor ?? "web" });
        }
        return { balance, applied: true };
    };

    const discounts = createDiscounts(db);
    const subscriptions = createSubscriptions(db, applyIn, discounts);

    async function recordPurchase(p: { sessionId: string; paymentIntent: string; discordId: string; cents: number; tbc: number; discount?: string }): Promise<void> {
        await db.transaction(async (tx) => {
            await tx.execute(sql`insert into ${users} (discord_id) values (${p.discordId}) on conflict (discord_id) do nothing`);
            // one at a time per user, two confirmations of the same purchase would collide on payment_intent
            await tx.execute(sql`select 1 from ${users} where discord_id = ${p.discordId} for update`);
            const rows = await tx.execute(sql`
                insert into purchases (session_id, payment_intent, discord_id, cents, tbc)
                values (${p.sessionId}, ${p.paymentIntent}, ${p.discordId}, ${p.cents}, ${p.tbc})
                on conflict (session_id) do nothing returning session_id`);
            if (rows.length === 0) return;
            await applyIn(tx, p.discordId, p.tbc, "compra de TBC", `stripe:${p.sessionId}`, { actor: "stripe" });
            // already paid: it counts even if the code ran out meanwhile
            if (p.discount) await discounts.confirmIn(tx, p.discount, p.discordId, p.sessionId);
        });
    }

    // `share` is the refunded part (0 to 1). safe to repeat, it only moves the difference
    async function settlePurchase(paymentIntent: string, share: number): Promise<boolean> {
        return db.transaction(async (tx) => {
            const [p] = await tx.execute<Record<string, any>>(sql`
                select discord_id, tbc, recovered from purchases where payment_intent = ${paymentIntent} for update`);
            if (!p) return false;
            const recovered = Number(p.recovered);
            const target = Math.min(Number(p.tbc), Math.max(0, Math.floor(Number(p.tbc) * share)));
            let change = target - recovered; // > 0: take back, < 0: give back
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
        discounts,
        subscriptions,
        gifts: createGifts(db, subscriptions),
        community: createCommunity(db),
        notices: createNotices(db),
        close: () => client.close(),
    };
}

export type Db = ReturnType<typeof createDb>;
