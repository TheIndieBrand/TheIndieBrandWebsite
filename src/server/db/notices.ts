// messages for the user, sent by discord (bot.ts). written in the same transaction as what they tell, so none is lost or invented
import { sql } from "drizzle-orm";
import type { Drizzle, Tx } from "./index.ts";

export type NoticeKind = "renewal" | "paused" | "level";
export type NoticeResult = "sent" | "blocked" | "failed";

export interface Notice {
    id: number;
    discordId: string;
    kind: NoticeKind;
    text: string;
    attempts: number;
}

type Raw = Record<string, any>;

// the same reference is only told once
export async function noticeIn(tx: Tx, n: { discordId: string; kind: NoticeKind; reference: string; text: string }, now?: Date): Promise<void> {
    await tx.execute(sql`
        insert into notices (discord_id, kind, reference, text, created_at)
        values (${n.discordId}, ${n.kind}, ${n.reference}, ${n.text}, coalesce(${now?.toISOString() ?? null}::timestamptz, now()))
        on conflict (discord_id, reference) do nothing`);
}

export function createNotices(db: Drizzle) {
    return {
        // takes one for 5 minutes, so two servers at once never send the same. after a day it is old news
        async take(now = new Date()): Promise<Notice | null> {
            const at = now.toISOString();
            const [r] = await db.execute<Raw>(sql`
                update notices set attempts = attempts + 1, retry_at = ${at}::timestamptz + interval '5 minutes'
                where id = (
                    select id from notices
                    where done_at is null and (retry_at is null or retry_at <= ${at}::timestamptz) and created_at > ${at}::timestamptz - interval '1 day'
                    order by id limit 1 for update skip locked)
                returning id, discord_id, kind, text, attempts`);
            return r ? { id: Number(r.id), discordId: r.discord_id, kind: r.kind, text: r.text, attempts: Number(r.attempts) } : null;
        },

        async finish(id: number, result: NoticeResult): Promise<void> {
            await db.execute(sql`update notices set done_at = now(), result = ${result} where id = ${id}`);
        },

        // not its fault: the attempt doesn't count
        async postpone(id: number, until: Date): Promise<void> {
            await db.execute(sql`update notices set attempts = attempts - 1, retry_at = ${until.toISOString()} where id = ${id}`);
        },
    };
}

export type Notices = ReturnType<typeof createNotices>;
