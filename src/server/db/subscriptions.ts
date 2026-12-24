// subscriptions paid in TBC. every charge goes through the ledger with `sub:<id>:<month>`, so a month is never charged twice
// always lock the user before the subscription. `now` is a parameter so the tests can travel in time
import { sql } from "drizzle-orm";
import { discounted } from "../tbc/discounted.ts";
import type { Discounts } from "./discounts.ts";
import type { Logo } from "../tbc/logos.ts";
import { TbcError, type ApplyIn, type Drizzle, type Tx } from "./index.ts";
import { noticeIn } from "./notices.ts";

export const GRACE_DAYS = 3;
const GRACE_MS = GRACE_DAYS * 24 * 60 * 60 * 1000;

export type SubscriptionStatus = "active" | "past_due" | "paused" | "ended";

export interface PlanRow {
    id: string;
    serviceId: string;
    serviceName: string;
    logoHash: string | null;
    name: string;
    description: string;
    price: number;
    retired: boolean;
    serviceDisabled: boolean;
    // active or past_due
    subscribers: number;
}

export interface SubscriptionRow {
    id: number;
    discordId: string;
    planId: string;
    planName: string;
    serviceId: string;
    serviceName: string;
    logoHash: string | null;
    price: number;
    status: SubscriptionStatus;
    periods: number;
    // null: a gift that lasts forever
    periodEnd: Date | null;
    createdAt: Date;
    cancelledAt: Date | null;
    gift: boolean;
    discount: SubDiscount | null;
}

export interface SubDiscount {
    code: string;
    price: number;
    // discounted months, null: all of them
    periods: number | null;
}

type Raw = Record<string, any>;
const nf = new Intl.NumberFormat("es-ES", { useGrouping: "always" });
const dayFormat = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", timeZone: "Europe/Madrid" });
const date = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));

const PLAN = sql`
    select p.id, p.service_id, s.name as service_name, p.name, p.description, p.price, p.logo_hash,
           p.disabled_at is not null as retired, s.disabled_at is not null as service_disabled,
           (select count(*) from subscriptions x where x.plan_id = p.id and x.status in ('active', 'past_due')) as subscribers
    from plans p join services s on s.id = p.service_id`;

const SUB = sql`
    select x.id, x.discord_id, x.plan_id, p.name as plan_name, p.logo_hash, x.service_id, s.name as service_name, x.price,
           x.status, x.periods, x.period_end, x.created_at, x.cancelled_at, x.gift,
           x.discount_code, x.discount_price, x.discount_periods, s.disabled_at is not null as service_disabled
    from subscriptions x join plans p on p.id = x.plan_id join services s on s.id = x.service_id`;

const plan = (r: Raw): PlanRow => ({
    id: r.id,
    serviceId: r.service_id,
    serviceName: r.service_name,
    logoHash: r.logo_hash,
    name: r.name,
    description: r.description,
    price: Number(r.price),
    retired: r.retired,
    serviceDisabled: r.service_disabled,
    subscribers: Number(r.subscribers),
});

const subscription = (r: Raw): SubscriptionRow => ({
    id: Number(r.id),
    discordId: r.discord_id,
    planId: r.plan_id,
    planName: r.plan_name,
    serviceId: r.service_id,
    serviceName: r.service_name,
    logoHash: r.logo_hash,
    price: Number(r.price),
    status: r.status,
    periods: Number(r.periods),
    periodEnd: r.period_end ? date(r.period_end) : null,
    createdAt: date(r.created_at),
    cancelledAt: r.cancelled_at ? date(r.cancelled_at) : null,
    gift: r.gift,
    discount: r.discount_code
        ? { code: r.discount_code, price: Number(r.discount_price), periods: r.discount_periods === null ? null : Number(r.discount_periods) }
        : null,
});

// whether the service must be provided right now
export function hasAccess(s: SubscriptionRow, now: Date): boolean {
    return accessUntil(s, now) !== null || (s.status === "active" && s.periodEnd === null);
}

function priceOf(s: { price: number; discount?: SubDiscount | null }, month: number): number {
    const d = s.discount;
    return d && (d.periods === null || month <= d.periods) ? d.price : s.price;
}

// what the next month will cost
export const nextPrice = (s: SubscriptionRow) => priceOf(s, s.periods + 1);

// until when the service must be provided, null if it already isn't or if it never ends (see hasAccess)
export function accessUntil(s: SubscriptionRow, now: Date): Date | null {
    if ((s.status !== "active" && s.status !== "past_due") || !s.periodEnd) return null;
    const until = s.cancelledAt || s.gift ? s.periodEnd : new Date(s.periodEnd.getTime() + (s.periodEnd <= now ? GRACE_MS : 0));
    return until > now ? until : null;
}

// counted from the first day and in local time: 31 jan, 28 feb, 31 mar
const monthsAfter = (start: Date, months: number) =>
    sql`((${start.toISOString()}::timestamptz at time zone 'Europe/Madrid') + make_interval(months => ${months}::int)) at time zone 'Europe/Madrid'`;

export function createSubscriptions(db: Drizzle, applyIn: ApplyIn, discounts: Discounts) {
    const q = (query: ReturnType<typeof sql>) => db.execute<Raw>(query) as Promise<Raw[]>;

    const lockUser = (tx: Tx, discordId: string) => tx.execute(sql`select 1 from users where discord_id = ${discordId} for update`);

    async function lockOwn(tx: Tx, id: number, discordId: string): Promise<Raw | null> {
        await lockUser(tx, discordId);
        const [r] = await tx.execute<Raw>(sql`${SUB} where x.id = ${id} and x.discord_id = ${discordId} for update of x`);
        return r ?? null;
    }

    async function end(tx: Tx, id: number, now: Date): Promise<void> {
        await tx.execute(sql`update subscriptions set status = 'ended', ended_at = ${now.toISOString()} where id = ${id}`);
    }

    type New = { discordId: string; planId: string; planName: string; serviceId: string; price: number; discount: SubDiscount | null };

    async function start(tx: Tx, s: New, now: Date): Promise<number> {
        const [r] = await tx.execute<Raw>(sql`
            insert into subscriptions (discord_id, plan_id, service_id, price, status, periods, period_end, created_at, discount_code, discount_price, discount_periods)
            values (${s.discordId}, ${s.planId}, ${s.serviceId}, ${s.price}, 'active', 1, ${monthsAfter(now, 1)}, ${now.toISOString()},
                    ${s.discount?.code ?? null}, ${s.discount?.price ?? null}, ${s.discount?.periods ?? null})
            returning id`);
        const id = Number(r!.id);
        await charge(tx, { ...s, id }, 1);
        return id;
    }

    async function charge(tx: Tx, s: Omit<New, "planId"> & { id: number }, month: number): Promise<void> {
        await applyIn(tx, s.discordId, -priceOf(s, month), `suscripción ${s.planName}`, `sub:${s.id}:${month}`, { actor: `svc:${s.serviceId}`, xp: true });
    }

    // `price` is what the user saw, if it changed meanwhile nothing is charged
    async function subscribe(discordId: string, planId: string, price: number, now = new Date(), code: string | null = null): Promise<number> {
        return db.transaction(async (tx) => {
            await tx.execute(sql`insert into users (discord_id) values (${discordId}) on conflict (discord_id) do nothing`);
            await lockUser(tx, discordId);
            const [r] = await tx.execute<Raw>(sql`${PLAN} where p.id = ${planId}`);
            if (!r || r.retired || r.service_disabled) throw new TbcError("unavailable", "ese plan no está disponible");
            const p = plan(r);
            const [live] = await tx.execute<Raw>(sql`
                select 1 from subscriptions where discord_id = ${discordId} and service_id = ${p.serviceId} and status <> 'ended'`);
            if (live) throw new TbcError("subscribed", "ya tienes una suscripción de este servicio");
            if (p.price !== price) throw new TbcError("price_changed", "el precio ha cambiado");
            const d = code ? await discounts.takeIn(tx, code, discordId, planId, now) : null;
            const discount = d && { code: d.code, price: discounted(price, d.percent), periods: d.months };
            const id = await start(tx, { discordId, planId, planName: p.name, serviceId: p.serviceId, price, discount }, now);
            if (d) await discounts.confirmIn(tx, d.code, discordId, `sub:${id}`);
            return id;
        });
    }

    // a gift. one of the same plan is replaced and what was left of it is added, so nobody loses paid time
    // needs the user locked
    async function grantIn(tx: Tx, discordId: string, planId: string, d: { months: number | null; until: Date | null }, now: Date): Promise<number> {
        const [r] = await tx.execute<Raw>(sql`${PLAN} where p.id = ${planId}`);
        if (!r || r.service_disabled) throw new TbcError("unavailable", "el servicio no está disponible");
        const { serviceId } = plan(r);
        const [l] = await tx.execute<Raw>(sql`
            ${SUB} where x.discord_id = ${discordId} and x.service_id = ${serviceId} and x.status <> 'ended' for update of x`);
        let from = now;
        if (l) {
            const s = subscription(l);
            if (s.planId !== planId) throw new TbcError("other_plan", `ya hay una suscripción a otro plan de ${s.serviceName}`);
            if (!s.periodEnd) throw new TbcError("already", "ya tiene esa suscripción para siempre");
            if (s.status === "active" && s.periodEnd > now) from = s.periodEnd;
            if (d.until && d.until <= from) throw new TbcError("already", "ya tiene esa suscripción hasta más tarde");
            await end(tx, s.id, now);
        }
        const until = d.until ? sql`${d.until.toISOString()}::timestamptz` : d.months ? monthsAfter(from, d.months) : sql`null`;
        const [x] = await tx.execute<Raw>(sql`
            insert into subscriptions (discord_id, plan_id, service_id, price, status, periods, period_end, created_at, gift)
            values (${discordId}, ${planId}, ${serviceId}, 0, 'active', 1, ${until}, ${now.toISOString()}, true) returning id`);
        return Number(x!.id);
    }

    // what is paid is kept until period_end, if nothing is paid it ends now
    async function cancel(discordId: string, id: number, now = new Date()): Promise<boolean> {
        return db.transaction(async (tx) => {
            const r = await lockOwn(tx, id, discordId);
            if (!r || r.status === "ended" || r.gift) return false;
            const s = subscription(r);
            if (s.status === "active" && s.periodEnd! > now) {
                await tx.execute(sql`update subscriptions set cancelled_at = coalesce(cancelled_at, ${now.toISOString()}) where id = ${id}`);
            } else await end(tx, id, now);
            return true;
        });
    }

    // undoes a cancellation for free, or pays a new month of a paused one at the price it had
    async function resume(discordId: string, id: number, now = new Date()): Promise<boolean> {
        return db.transaction(async (tx) => {
            const r = await lockOwn(tx, id, discordId);
            if (!r || r.status === "ended" || r.gift) return false;
            if (r.service_disabled) throw new TbcError("unavailable", "el servicio no está disponible");
            const s = subscription(r);
            if (s.status === "paused") {
                await end(tx, id, now);
                // the discounted months that were left
                const d = s.discount;
                const discount = d && (d.periods === null || d.periods > s.periods) ? { ...d, periods: d.periods === null ? null : d.periods - s.periods } : null;
                await start(tx, { ...s, discount }, now);
            } else if (s.cancelledAt) {
                if (s.periodEnd! <= now) return false;
                await tx.execute(sql`update subscriptions set cancelled_at = null where id = ${id}`);
            }
            return true;
        });
    }

    async function renew(discordId: string, id: number, now: Date): Promise<void> {
        await db.transaction(async (tx) => {
            const r = await lockOwn(tx, id, discordId);
            if (!r) return;
            const s = subscription(r);
            if ((s.status !== "active" && s.status !== "past_due") || !s.periodEnd || s.periodEnd > now) return;
            if (s.cancelledAt || s.gift) return end(tx, id, now);
            // also after a long outage: a month that nobody could use is not charged
            if (now.getTime() >= s.periodEnd.getTime() + GRACE_MS) {
                await tx.execute(sql`update subscriptions set status = 'paused' where id = ${id}`);
                // with the service off they can't resume it, so there is nothing to do
                if (!r.service_disabled) {
                    await noticeIn(tx, {
                        discordId,
                        kind: "paused",
                        reference: `paused:${id}`,
                        text: `Tu suscripción a **${s.planName}** (${s.serviceName}) está en pausa porque no se pudo renovar. No debes nada: puedes reanudarla cuando quieras desde tu perfil.`,
                    }, now);
                }
                return;
            }
            let paid = false;
            if (!r.service_disabled) {
                try {
                    await charge(tx, s, s.periods + 1);
                    paid = true;
                } catch (e) {
                    // thrown before writing anything, the transaction is still good
                    if (!(e instanceof TbcError) || e.code !== "insufficient") throw e;
                    const limit = dayFormat.format(new Date(s.periodEnd.getTime() + GRACE_MS));
                    await noticeIn(tx, {
                        discordId,
                        kind: "renewal",
                        reference: `renewal:${id}:${s.periods + 1}`,
                        text: `No se ha podido renovar tu suscripción a **${s.planName}** (${s.serviceName}): cuesta ${nf.format(nextPrice(s))} TBC y no te llega el saldo. Si recargas antes del ${limit} se renueva sola; si no, se pausará.`,
                    }, now);
                }
            }
            await tx.execute(
                paid
                    ? sql`update subscriptions set status = 'active', periods = ${s.periods + 1}, period_end = ${monthsAfter(s.createdAt, s.periods + 1)} where id = ${id}`
                    : sql`update subscriptions set status = 'past_due' where id = ${id}`,
            );
        });
    }

    return {
        subscribe,
        grantIn,
        cancel,
        resume,

        async renewDue(now = new Date()): Promise<void> {
            const due = await q(sql`
                select id, discord_id from subscriptions
                where status in ('active', 'past_due') and period_end <= ${now.toISOString()} order by period_end`);
            for (const r of due) {
                try {
                    await renew(r.discord_id, Number(r.id), now);
                } catch (e) {
                    // one failure must not block the rest, it is tried again on the next run
                    console.error(`[suscripciones] no se pudo renovar la ${r.id}: ${(e as Error)?.name ?? "error"}`);
                }
            }
        },

        // admin: ends it now, without refund
        async endNow(id: number, now = new Date()): Promise<string | null> {
            const [r] = await q(sql`update subscriptions set status = 'ended', ended_at = ${now.toISOString()}
                where id = ${id} and status <> 'ended' returning discord_id`);
            return r ? r.discord_id : null;
        },

        async ofUser(discordId: string): Promise<SubscriptionRow[]> {
            return (await q(sql`${SUB} where x.discord_id = ${discordId} and x.status <> 'ended' order by x.id desc`)).map(subscription);
        },

        async ofService(discordId: string, serviceId: string): Promise<SubscriptionRow | null> {
            const [r] = await q(sql`${SUB} where x.discord_id = ${discordId} and x.service_id = ${serviceId} and x.status <> 'ended'`);
            return r ? subscription(r) : null;
        },

        async plan(id: string): Promise<PlanRow | null> {
            const [r] = await q(sql`${PLAN} where p.id = ${id}`);
            return r ? plan(r) : null;
        },

        async plans(serviceId: string): Promise<PlanRow[]> {
            return (await q(sql`${PLAN} where p.service_id = ${serviceId} order by p.disabled_at is not null, p.price`)).map(plan);
        },

        async allPlans(): Promise<PlanRow[]> {
            return (await q(sql`${PLAN} order by s.name, p.disabled_at is not null, p.price`)).map(plan);
        },

        async createPlan(p: Pick<PlanRow, "id" | "serviceId" | "name" | "description" | "price">, by: string): Promise<boolean> {
            const rows = await q(sql`
                insert into plans (id, service_id, name, description, price, created_by)
                values (${p.id}, ${p.serviceId}, ${p.name}, ${p.description}, ${p.price}, ${by})
                on conflict (id) do nothing returning id`);
            return rows.length > 0;
        },

        async updatePlan(p: Pick<PlanRow, "id" | "name" | "description" | "price">): Promise<void> {
            await q(sql`update plans set name = ${p.name}, description = ${p.description}, price = ${p.price} where id = ${p.id}`);
        },

        // null removes it
        async setPlanLogo(id: string, logo: Logo | null): Promise<void> {
            await q(sql`update plans set logo = ${logo?.data ?? null}, logo_type = ${logo?.type ?? null}, logo_hash = ${logo?.hash ?? null} where id = ${id}`);
        },

        async planLogo(id: string): Promise<Logo | null> {
            const [r] = await q(sql`select logo, logo_type, logo_hash from plans where id = ${id} and logo is not null`);
            return r ? { data: r.logo, type: r.logo_type, hash: r.logo_hash } : null;
        },

        async setPlanRetired(id: string, retired: boolean): Promise<void> {
            await q(sql`update plans set disabled_at = ${retired ? sql`now()` : sql`null`} where id = ${id}`);
        },
    };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
