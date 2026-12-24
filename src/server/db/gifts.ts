// subscriptions given away by the admin, directly or with a link /gift/<code>
import { sql } from "drizzle-orm";
import { TbcError, type Drizzle, type Tx } from "./index.ts";
import type { Subscriptions } from "./subscriptions.ts";

export type GiftState = "open" | "claimed" | "revoked" | "expired";

export interface GiftRow {
    code: string;
    planId: string;
    planName: string;
    serviceId: string;
    serviceName: string;
    logoHash: string | null;
    recipient: string | null;
    months: number | null;
    until: Date | null;
    createdAt: Date;
    claimedBy: string | null;
    claimedAt: Date | null;
    subscriptionId: number | null;
    revokedAt: Date | null;
}

export const GIFT_CODE = /^[A-Za-z0-9_-]{22}$/;
export const newGiftCode = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");

type Raw = Record<string, any>;
const date = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));

const GIFT = sql`
    select g.*, p.name as plan_name, p.service_id, p.logo_hash, s.name as service_name
    from gifts g join plans p on p.id = g.plan_id join services s on s.id = p.service_id`;

const gift = (r: Raw): GiftRow => ({
    code: r.code,
    planId: r.plan_id,
    planName: r.plan_name,
    serviceId: r.service_id,
    serviceName: r.service_name,
    logoHash: r.logo_hash,
    recipient: r.recipient,
    months: r.months === null ? null : Number(r.months),
    until: date(r.until),
    createdAt: date(r.created_at)!,
    claimedBy: r.claimed_by,
    claimedAt: date(r.claimed_at),
    subscriptionId: r.subscription_id === null ? null : Number(r.subscription_id),
    revokedAt: date(r.revoked_at),
});

export function giftState(g: GiftRow, now: Date): GiftState {
    if (g.claimedAt) return "claimed";
    if (g.revokedAt) return "revoked";
    return g.until && g.until <= now ? "expired" : "open";
}

export function createGifts(db: Drizzle, subscriptions: Pick<Subscriptions, "grantIn">) {
    async function claimIn(tx: Tx, code: string, discordId: string, now: Date): Promise<GiftRow> {
        await tx.execute(sql`insert into users (discord_id) values (${discordId}) on conflict (discord_id) do nothing`);
        await tx.execute(sql`select 1 from users where discord_id = ${discordId} for update`);
        const [r] = await tx.execute<Raw>(sql`${GIFT} where g.code = ${code} for update of g`);
        if (!r) throw new TbcError("unavailable", "ese regalo no existe");
        const g = gift(r);
        const state = giftState(g, now);
        // opening it again only shows it
        if (state === "claimed" && g.claimedBy === discordId) return g;
        if (g.recipient && g.recipient !== discordId) throw new TbcError("gift", "ese regalo es para otra persona");
        if (state === "claimed") throw new TbcError("gift", "ese regalo ya lo ha abierto otra persona");
        if (state !== "open") throw new TbcError("unavailable", "ese regalo ya no está disponible");
        const id = await subscriptions.grantIn(tx, discordId, g.planId, g, now);
        await tx.execute(sql`update gifts set claimed_by = ${discordId}, claimed_at = ${now.toISOString()}, subscription_id = ${id} where code = ${code}`);
        return { ...g, claimedBy: discordId, claimedAt: now, subscriptionId: id };
    }

    return {
        claim: (code: string, discordId: string, now = new Date()) => db.transaction((tx) => claimIn(tx, code, discordId, now)),

        // `code` comes from the form, so sending it twice makes one gift. `lastDay` is included, in Madrid time
        // `direct` gives it to the recipient right away
        async create(
            g: { code: string; planId: string; recipient: string | null; months: number | null; lastDay: string | null; direct: boolean },
            by: string,
            now = new Date(),
        ): Promise<void> {
            await db.transaction(async (tx) => {
                const rows = await tx.execute(sql`
                    insert into gifts (code, plan_id, recipient, months, until, created_by)
                    values (${g.code}, ${g.planId}, ${g.recipient}, ${g.months},
                            ((${g.lastDay}::date + 1)::timestamp at time zone 'Europe/Madrid'), ${by})
                    on conflict (code) do nothing returning code`);
                if (rows.length > 0 && g.direct) await claimIn(tx, g.code, g.recipient!, now);
            });
        },

        async revoke(code: string): Promise<boolean> {
            const rows = await db.execute(sql`update gifts set revoked_at = now()
                where code = ${code} and claimed_at is null and revoked_at is null returning code`);
            return rows.length > 0;
        },

        async get(code: string): Promise<GiftRow | null> {
            const [r] = await db.execute<Raw>(sql`${GIFT} where g.code = ${code}`);
            return r ? gift(r) : null;
        },

        async list(): Promise<GiftRow[]> {
            return [...(await db.execute<Raw>(sql`${GIFT} order by g.created_at desc limit 200`))].map(gift);
        },
    };
}
