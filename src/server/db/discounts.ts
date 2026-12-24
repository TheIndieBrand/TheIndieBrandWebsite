// discount codes, one use per person. always lock the user before the code
import { sql } from "drizzle-orm";
import { TbcError, type Drizzle, type Tx } from "./index.ts";

export type DiscountTarget = "tbc" | "subscriptions" | "all";

export interface DiscountRow {
    code: string;
    percent: number;
    target: DiscountTarget;
    planId: string | null;
    // only for subscriptions, null: every month
    months: number | null;
    maxUses: number | null;
    expiresAt: Date | null;
    createdAt: Date;
    disabledAt: Date | null;
    uses: number;
}

export interface DiscountUse {
    discordId: string;
    reference: string;
    pending: boolean;
    createdAt: Date;
}

// what the code is used for: buying TBC or a plan
export type Purchase = "tbc" | { plan: string };

export const DISCOUNT_CODE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
export const cleanCode = (v: unknown): string => (typeof v === "string" ? v.trim().toUpperCase() : "");

type Raw = Record<string, any>;
const date = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));
const no = (message: string) => new TbcError("discount", message);

const row = (r: Raw): DiscountRow => ({
    code: r.code,
    percent: Number(r.percent),
    target: r.target,
    planId: r.plan_id,
    months: r.months === null ? null : Number(r.months),
    maxUses: r.max_uses === null ? null : Number(r.max_uses),
    expiresAt: date(r.expires_at),
    createdAt: date(r.created_at)!,
    disabledAt: date(r.disabled_at),
    uses: Number(r.uses ?? 0),
});

export function createDiscounts(db: Drizzle) {
    const SELECT = sql`
        select d.*, (select count(*) from discount_uses u where u.code = d.code and (u.reserved_until is null or u.reserved_until > now())) as uses
        from discounts d`;

    // throws a message for the user if it can't be used. `own` is their own unpaid checkout, which a new one replaces
    async function check(run: Pick<Tx, "execute">, code: string, discordId: string, use: Purchase, now: Date): Promise<{ discount: DiscountRow; own: string | null }> {
        const at = now.toISOString();
        const [r] = DISCOUNT_CODE.test(code) ? await run.execute<Raw>(sql`select * from discounts where code = ${code}`) : [];
        const d = r && row(r);
        if (!d || d.disabledAt || (d.expiresAt && d.expiresAt <= now)) throw no("Ese código no existe o ya no vale.");
        if (use === "tbc" ? d.target === "subscriptions" : d.target === "tbc" || (d.planId !== null && d.planId !== use.plan)) {
            throw no("Ese código no sirve para esta compra.");
        }
        const [u] = await run.execute<Raw>(sql`
            select count(*) filter (where discord_id <> ${discordId} and (reserved_until is null or reserved_until > ${at})) as others,
                   bool_or(discord_id = ${discordId} and reserved_until is null) as used,
                   max(reference) filter (where discord_id = ${discordId} and reserved_until > ${at}) as own
            from discount_uses where code = ${code}`);
        if (u!.used) throw no("Ya has usado ese código.");
        if (d.maxUses !== null && Number(u!.others) >= d.maxUses) throw no("Ese código se ha agotado.");
        return { discount: d, own: u!.own ?? null };
    }

    const lock = (tx: Tx, code: string) => tx.execute(sql`select 1 from discounts where code = ${code} for update`);

    const put = (tx: Tx, code: string, discordId: string, reference: string, until: Date | null) =>
        tx.execute(sql`
            insert into discount_uses (code, discord_id, reference, reserved_until)
            values (${code}, ${discordId}, ${reference}, ${until?.toISOString() ?? null})
            on conflict (code, discord_id) do update set reference = excluded.reference, reserved_until = excluded.reserved_until`);

    return {
        check: (code: string, discordId: string, use: Purchase, now = new Date()) => check(db, code, discordId, use, now),

        // uses it up in a subscription, inside its transaction and with the user locked
        async takeIn(tx: Tx, code: string, discordId: string, plan: string, now: Date): Promise<DiscountRow> {
            await lock(tx, code);
            const { discount, own } = await check(tx, code, discordId, { plan }, now);
            if (own) throw no("Tienes un pago a medias con ese código. Termínalo o espera media hora.");
            return discount;
        },

        confirmIn: (tx: Tx, code: string, discordId: string, reference: string) => put(tx, code, discordId, reference, null),

        // holds a use while the user pays in stripe
        async reserve(code: string, discordId: string, token: string, until: Date): Promise<DiscountRow> {
            return db.transaction(async (tx) => {
                await tx.execute(sql`select 1 from users where discord_id = ${discordId} for update`);
                await lock(tx, code);
                const { discount } = await check(tx, code, discordId, "tbc", new Date());
                await put(tx, code, discordId, token, until);
                return discount;
            });
        },

        // false if a newer checkout took the reservation meanwhile
        async attach(code: string, discordId: string, token: string, sessionId: string): Promise<boolean> {
            const rows = await db.execute(sql`update discount_uses set reference = ${sessionId}
                where code = ${code} and discord_id = ${discordId} and reference = ${token} and reserved_until is not null returning code`);
            return rows.length > 0;
        },

        async release(code: string, discordId: string, reference: string): Promise<void> {
            await db.execute(sql`update discount_uses set reserved_until = now()
                where code = ${code} and discord_id = ${discordId} and reference = ${reference} and reserved_until is not null`);
        },

        async list(): Promise<DiscountRow[]> {
            return [...(await db.execute<Raw>(sql`${SELECT} order by d.disabled_at is not null, d.created_at desc limit 200`))].map(row);
        },

        async get(code: string): Promise<DiscountRow | null> {
            const [r] = await db.execute<Raw>(sql`${SELECT} where d.code = ${code}`);
            return r ? row(r) : null;
        },

        async uses(code: string): Promise<DiscountUse[]> {
            const rows = await db.execute<Raw>(sql`select discord_id, reference, reserved_until, created_at from discount_uses
                where code = ${code} and (reserved_until is null or reserved_until > now()) order by created_at desc limit 200`);
            return [...rows].map((r) => ({ discordId: r.discord_id, reference: r.reference, pending: r.reserved_until !== null, createdAt: date(r.created_at)! }));
        },

        // `lastDay` is included, in Madrid time
        async create(d: Pick<DiscountRow, "code" | "percent" | "target" | "planId" | "months" | "maxUses"> & { lastDay: string | null }, by: string): Promise<boolean> {
            const rows = await db.execute(sql`
                insert into discounts (code, percent, target, plan_id, months, max_uses, expires_at, created_by)
                values (${d.code}, ${d.percent}, ${d.target}, ${d.planId}, ${d.months}, ${d.maxUses},
                        ((${d.lastDay}::date + 1)::timestamp at time zone 'Europe/Madrid'), ${by})
                on conflict (code) do nothing returning code`);
            return rows.length > 0;
        },

        async setDisabled(code: string, disabled: boolean): Promise<void> {
            await db.execute(sql`update discounts set disabled_at = ${disabled ? sql`now()` : sql`null`} where code = ${code}`);
        },
    };
}

export type Discounts = ReturnType<typeof createDiscounts>;
