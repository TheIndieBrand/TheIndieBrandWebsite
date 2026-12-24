// community xp. like the TBC ledger: one row per change, and the same reference never counts twice
import { sql } from "drizzle-orm";
import { levelOf } from "../tbc/levels.ts";
import { TbcError, type Drizzle, type Tx } from "./index.ts";
import { noticeIn } from "./notices.ts";

export interface XpChange {
    xp: number;
    before: number;
    applied: boolean;
}

export interface XpEvent {
    delta: number;
    reason: string;
    actor: string;
    createdAt: Date;
}

export interface XpInput {
    discordId: string;
    delta: number;
    reason: string;
    reference: string;
    actor: string;
}

type Raw = Record<string, any>;

// the user row must exist and be locked by `tx`
export async function addXpIn(tx: Tx, e: XpInput): Promise<XpChange> {
    await tx.execute(sql`insert into community (discord_id) values (${e.discordId}) on conflict (discord_id) do nothing`);
    const [row] = await tx.execute<Raw>(sql`select xp from community where discord_id = ${e.discordId}`);
    const before = Number(row!.xp);
    const [dup] = await tx.execute<Raw>(sql`select delta from xp_events where discord_id = ${e.discordId} and reference = ${e.reference}`);
    if (dup) {
        if (Number(dup.delta) !== e.delta) throw new TbcError("conflict", "esa referencia ya se usó con otra cantidad");
        return { xp: before, before, applied: false };
    }
    const xp = before + e.delta;
    if (!Number.isSafeInteger(xp)) throw new TbcError("invalid", "XP fuera de rango");
    if (xp < 0) throw new TbcError("insufficient", "no tiene tanta XP");
    await tx.execute(sql`update community set xp = ${xp}, updated_at = now() where discord_id = ${e.discordId}`);
    await tx.execute(sql`
        insert into xp_events (discord_id, delta, xp_after, reason, reference, actor)
        values (${e.discordId}, ${e.delta}, ${xp}, ${e.reason}, ${e.reference}, ${e.actor})`);
    const level = levelOf(xp);
    if (level.level > levelOf(before).level) {
        await noticeIn(tx, {
            discordId: e.discordId,
            kind: "level",
            reference: `level:${level.level}`,
            text: `Has subido al nivel ${level.level} de la comunidad de The Indie Brand: **${level.name}**.`,
        });
    }
    return { xp, before, applied: true };
}

export function createCommunity(db: Drizzle) {
    return {
        async addXp(e: XpInput): Promise<XpChange> {
            return db.transaction(async (tx) => {
                await tx.execute(sql`insert into users (discord_id) values (${e.discordId}) on conflict (discord_id) do nothing`);
                await tx.execute(sql`select 1 from users where discord_id = ${e.discordId} for update`);
                return addXpIn(tx, e);
            });
        },

        async xp(discordId: string): Promise<number> {
            const [r] = await db.execute<Raw>(sql`select xp from community where discord_id = ${discordId}`);
            return r ? Number(r.xp) : 0;
        },

        async events(discordId: string, limit: number): Promise<XpEvent[]> {
            const rows = await db.execute<Raw>(sql`
                select delta, reason, actor, created_at from xp_events where discord_id = ${discordId} order by id desc limit ${limit}`);
            return [...rows].map((r) => ({ delta: Number(r.delta), reason: r.reason, actor: r.actor, createdAt: new Date(r.created_at) }));
        },
    };
}
