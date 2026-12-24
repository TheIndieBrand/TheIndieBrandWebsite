// balance changes always go through applyTbc (src/server/db/index.ts). nothing here deletes rows
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.ts";

export interface ServiceRow {
    id: string;
    name: string;
    canRead: boolean;
    canCharge: boolean;
    canCredit: boolean;
    maxCharge: number | null;
    maxCredit: number;
    canXp: boolean;
    maxXp: number;
    createdAt: Date;
    disabledAt: Date | null;
}

export interface KeyRow {
    id: number;
    serviceId: string;
    hint: string;
    createdAt: Date;
    createdBy: string;
    lastUsedAt: Date | null;
    revokedAt: Date | null;
    revokedBy: string | null;
}

export interface TxRow {
    id: number;
    discordId: string;
    delta: number;
    balanceAfter: number;
    reason: string;
    reference: string | null;
    actor: string | null;
    createdAt: Date;
}

export interface PurchaseRow {
    paymentIntent: string;
    discordId: string;
    cents: number;
    tbc: number;
    toRecover: number;
    recovered: number;
    createdAt: Date;
}

export interface UserInfo {
    discordId: string;
    tbc: number;
    createdAt: Date;
    lastSeenAt: Date;
}

type Raw = Record<string, any>;
const num = (v: unknown) => Number(v);
const date = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));
const dateOrNull = (v: unknown) => (v === null || v === undefined ? null : date(v));

function service(r: Raw): ServiceRow {
    return {
        id: r.id,
        name: r.name,
        canRead: r.can_read,
        canCharge: r.can_charge,
        canCredit: r.can_credit,
        maxCharge: r.max_charge === null ? null : num(r.max_charge),
        maxCredit: num(r.max_credit),
        canXp: r.can_xp,
        maxXp: num(r.max_xp),
        createdAt: date(r.created_at),
        disabledAt: dateOrNull(r.disabled_at),
    };
}

function key(r: Raw): KeyRow {
    return {
        id: num(r.id),
        serviceId: r.service_id,
        hint: r.hint,
        createdAt: date(r.created_at),
        createdBy: r.created_by,
        lastUsedAt: dateOrNull(r.last_used_at),
        revokedAt: dateOrNull(r.revoked_at),
        revokedBy: r.revoked_by ?? null,
    };
}

function tx(r: Raw): TxRow {
    return {
        id: num(r.id),
        discordId: r.discord_id,
        delta: num(r.delta),
        balanceAfter: num(r.balance_after),
        reason: r.reason,
        reference: r.reference ?? null,
        actor: r.actor ?? null,
        createdAt: date(r.created_at),
    };
}

const SERVICE_COLS = sql`id, name, can_read, can_charge, can_credit, max_charge, max_credit, can_xp, max_xp, created_at, disabled_at`;
const TX_COLS = sql`id, discord_id, delta, balance_after, reason, reference, actor, created_at`;

const KEY_TOUCH = sql`interval '5 minutes'`;

export function createStore(d: Db) {
    const q = <T extends Raw>(query: ReturnType<typeof sql>) => d.db.execute<T>(query) as Promise<T[]>;

    return {
        async findKey(hash: string): Promise<{ keyId: number; service: ServiceRow } | null> {
            const [r] = await q(sql`
                select k.id as key_id, s.id, s.name, s.can_read, s.can_charge, s.can_credit, s.max_charge, s.max_credit, s.can_xp, s.max_xp,
               s.created_at, s.disabled_at
                from service_keys k join services s on s.id = k.service_id
                where k.key_hash = ${hash} and k.revoked_at is null`);
            return r ? { keyId: num(r.key_id), service: service(r) } : null;
        },

        async touchKey(keyId: number): Promise<void> {
            await q(sql`update service_keys set last_used_at = now()
                where id = ${keyId} and (last_used_at is null or last_used_at < now() - ${KEY_TOUCH})`);
        },

        async balance(discordId: string): Promise<number | null> {
            const [r] = await q(sql`select tbc from users where discord_id = ${discordId}`);
            return r ? num(r.tbc) : null;
        },

        async user(discordId: string): Promise<UserInfo | null> {
            const [r] = await q(sql`select discord_id, tbc, created_at, last_seen_at from users where discord_id = ${discordId}`);
            return r ? { discordId: r.discord_id, tbc: num(r.tbc), createdAt: date(r.created_at), lastSeenAt: date(r.last_seen_at) } : null;
        },

        async transactions(filter: { discordId?: string; actor?: string; limit: number }): Promise<TxRow[]> {
            const where = [
                filter.discordId ? sql`discord_id = ${filter.discordId}` : null,
                filter.actor ? sql`actor = ${filter.actor}` : null,
            ].filter(Boolean) as ReturnType<typeof sql>[];
            const clause = where.length ? sql`where ${sql.join(where, sql` and `)}` : sql``;
            const rows = await q(sql`select ${TX_COLS} from tbc_transactions ${clause} order by id desc limit ${filter.limit}`);
            return rows.map(tx);
        },

        async purchases(filter: { discordId?: string; limit: number }): Promise<PurchaseRow[]> {
            const where = filter.discordId ? sql`where discord_id = ${filter.discordId}` : sql``;
            const rows = await q(sql`select payment_intent, discord_id, cents, tbc, to_recover, recovered, created_at
                from purchases ${where} order by created_at desc limit ${filter.limit}`);
            return rows.map((r) => ({
                paymentIntent: r.payment_intent,
                discordId: r.discord_id,
                cents: num(r.cents),
                tbc: num(r.tbc),
                toRecover: num(r.to_recover),
                recovered: num(r.recovered),
                createdAt: date(r.created_at),
            }));
        },

        async services(): Promise<(ServiceRow & { activeKeys: number })[]> {
            const rows = await q(sql`
                select ${SERVICE_COLS},
               (select count(*) from service_keys k where k.service_id = services.id and k.revoked_at is null) as active_keys
                from services order by disabled_at is not null, id`);
            return rows.map((r) => ({ ...service(r), activeKeys: num(r.active_keys) }));
        },

        async service(id: string): Promise<ServiceRow | null> {
            const [r] = await q(sql`select ${SERVICE_COLS} from services where id = ${id}`);
            return r ? service(r) : null;
        },

        async createService(s: Omit<ServiceRow, "createdAt" | "disabledAt">, by: string): Promise<boolean> {
            const rows = await q(sql`
                insert into services (id, name, can_read, can_charge, can_credit, max_charge, max_credit, can_xp, max_xp, created_by)
                values (${s.id}, ${s.name}, ${s.canRead}, ${s.canCharge}, ${s.canCredit}, ${s.maxCharge}, ${s.maxCredit}, ${s.canXp}, ${s.maxXp}, ${by})
                on conflict (id) do nothing returning id`);
            return rows.length > 0;
        },

        async updateService(s: Omit<ServiceRow, "createdAt" | "disabledAt">): Promise<void> {
            await q(sql`update services set name = ${s.name}, can_read = ${s.canRead}, can_charge = ${s.canCharge},
                can_credit = ${s.canCredit}, max_charge = ${s.maxCharge}, max_credit = ${s.maxCredit},
                can_xp = ${s.canXp}, max_xp = ${s.maxXp}
                where id = ${s.id}`);
        },

        async setServiceDisabled(id: string, disabled: boolean): Promise<void> {
            await q(sql`update services set disabled_at = ${disabled ? sql`now()` : sql`null`} where id = ${id}`);
        },

        async keys(serviceId: string): Promise<KeyRow[]> {
            const rows = await q(sql`select id, service_id, hint, created_at, created_by, last_used_at, revoked_at, revoked_by
                from service_keys where service_id = ${serviceId} order by revoked_at is not null, id desc`);
            return rows.map(key);
        },

        async createKey(serviceId: string, hash: string, hint: string, by: string): Promise<void> {
            await q(sql`insert into service_keys (service_id, key_hash, hint, created_by) values (${serviceId}, ${hash}, ${hint}, ${by})`);
        },

        async revokeKey(keyId: number, by: string): Promise<string | null> {
            const [r] = await q(sql`update service_keys set revoked_at = now(), revoked_by = ${by}
                where id = ${keyId} and revoked_at is null returning service_id`);
            return r ? r.service_id : null;
        },
    };
}

export type Store = ReturnType<typeof createStore>;
