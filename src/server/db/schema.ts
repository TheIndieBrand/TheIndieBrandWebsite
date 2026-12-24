import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const users = pgTable(
    "users",
    {
        discordId: text("discord_id").primaryKey(),
        tbc: bigint("tbc", { mode: "number" }).notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        // whoever writes tbc must also set updated_at
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
        lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("users_discord_id_snowflake", sql`${t.discordId} ~ '^[0-9]{17,20}$'`),
        check("users_tbc_non_negative", sql`${t.tbc} >= 0`),
    ],
);

export type User = typeof users.$inferSelect;

// TBC ledger. rows are never updated or deleted (triggers in migrations 0001 and 0002)
export const tbcTransactions = pgTable(
    "tbc_transactions",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        delta: bigint("delta", { mode: "number" }).notNull(),
        balanceAfter: bigint("balance_after", { mode: "number" }).notNull(),
        reason: text("reason").notNull(),
        reference: text("reference"),
        // `svc:<id>`, `admin:<discord id>` or `stripe`. null before migration 0003
        actor: text("actor"),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("tbc_tx_actor_len", sql`${t.actor} is null or char_length(${t.actor}) between 1 and 64`),
        check("tbc_tx_delta_nonzero", sql`${t.delta} <> 0`),
        check("tbc_tx_balance_non_negative", sql`${t.balanceAfter} >= 0`),
        check("tbc_tx_reason_len", sql`char_length(${t.reason}) between 1 and 64`),
        check("tbc_tx_reference_len", sql`${t.reference} is null or char_length(${t.reference}) between 1 and 128`),
        index("tbc_tx_user_created_idx").on(t.discordId, t.createdAt),
        uniqueIndex("tbc_tx_user_reference_uq").on(t.discordId, t.reference).where(sql`${t.reference} is not null`),
    ],
);

export type TbcTransaction = typeof tbcTransactions.$inferSelect;

// services are never deleted, only disabled
export const services = pgTable(
    "services",
    {
        id: text("id").primaryKey(),
        name: text("name").notNull(),
        canRead: boolean("can_read").notNull().default(false),
        canCharge: boolean("can_charge").notNull().default(false),
        canCredit: boolean("can_credit").notNull().default(false),
        maxCharge: bigint("max_charge", { mode: "number" }),
        // without a cap a compromised service could create unlimited TBC
        maxCredit: bigint("max_credit", { mode: "number" }).notNull().default(0),
        canXp: boolean("can_xp").notNull().default(false),
        maxXp: bigint("max_xp", { mode: "number" }).notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        disabledAt: timestamp("disabled_at", { withTimezone: true }),
    },
    (t) => [
        check("services_id_slug", sql`${t.id} ~ '^[a-z0-9][a-z0-9-]{1,31}$'`),
        check("services_name_len", sql`char_length(${t.name}) between 1 and 64`),
        check("services_max_charge_pos", sql`${t.maxCharge} is null or ${t.maxCharge} > 0`),
        check("services_max_credit_non_negative", sql`${t.maxCredit} >= 0`),
        check("services_max_xp_non_negative", sql`${t.maxXp} >= 0`),
    ],
);

export type Service = typeof services.$inferSelect;

// only the SHA-256 is stored, the key has 256 random bits so no slow hash is needed
export const serviceKeys = pgTable(
    "service_keys",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        serviceId: text("service_id")
            .notNull()
            .references(() => services.id, { onDelete: "restrict" }),
        keyHash: text("key_hash").notNull(),
        hint: text("hint").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
        revokedBy: text("revoked_by"),
    },
    (t) => [
        check("service_keys_hash_hex", sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
        uniqueIndex("service_keys_hash_uq").on(t.keyHash),
        index("service_keys_service_idx").on(t.serviceId),
    ],
);

export type ServiceKey = typeof serviceKeys.$inferSelect;

// the session id as primary key is what prevents crediting twice. no card or payer data
export const purchases = pgTable(
    "purchases",
    {
        sessionId: text("session_id").primaryKey(),
        paymentIntent: text("payment_intent").notNull(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        cents: integer("cents").notNull(),
        tbc: bigint("tbc", { mode: "number" }).notNull(),
        toRecover: bigint("to_recover", { mode: "number" }).notNull().default(0),
        // lower than to_recover means the user had already spent the rest
        recovered: bigint("recovered", { mode: "number" }).notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("purchases_positive", sql`${t.cents} > 0 and ${t.tbc} > 0`),
        check("purchases_recover_range", sql`${t.toRecover} between 0 and ${t.tbc} and ${t.recovered} between 0 and ${t.tbc}`),
        uniqueIndex("purchases_payment_intent_uq").on(t.paymentIntent),
        index("purchases_user_idx").on(t.discordId, t.createdAt),
    ],
);

// `price` only applies to new subscriptions. plans are never deleted, only retired
export const plans = pgTable(
    "plans",
    {
        id: text("id").primaryKey(),
        serviceId: text("service_id")
            .notNull()
            .references(() => services.id, { onDelete: "restrict" }),
        name: text("name").notNull(),
        description: text("description").notNull().default(""),
        price: bigint("price", { mode: "number" }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        disabledAt: timestamp("disabled_at", { withTimezone: true }),
        // base64
        logo: text("logo"),
        logoType: text("logo_type"),
        logoHash: text("logo_hash"),
    },
    (t) => [
        check("plans_logo_whole", sql`num_nulls(${t.logo}, ${t.logoType}, ${t.logoHash}) in (0, 3)`),
        check("plans_logo_len", sql`char_length(${t.logo}) <= 65536`),
        check("plans_logo_type", sql`${t.logoType} in ('image/png', 'image/jpeg', 'image/webp')`),
        check("plans_id_slug", sql`${t.id} ~ '^[a-z0-9][a-z0-9-]{1,47}$'`),
        check("plans_name_len", sql`char_length(${t.name}) between 1 and 48`),
        check("plans_description_len", sql`char_length(${t.description}) <= 280`),
        check("plans_price_positive", sql`${t.price} > 0`),
        index("plans_service_idx").on(t.serviceId),
    ],
);

// percentage off TBC purchases, subscriptions or both. never edited or deleted, only disabled
export const discounts = pgTable(
    "discounts",
    {
        code: text("code").primaryKey(),
        percent: integer("percent").notNull(),
        target: text("target", { enum: ["tbc", "subscriptions", "all"] }).notNull(),
        planId: text("plan_id").references(() => plans.id, { onDelete: "restrict" }),
        // discounted months of a subscription, null: all of them
        months: integer("months"),
        maxUses: integer("max_uses"),
        expiresAt: timestamp("expires_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        disabledAt: timestamp("disabled_at", { withTimezone: true }),
    },
    (t) => [
        check("discounts_code", sql`${t.code} ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'`),
        check("discounts_percent", sql`${t.percent} between 1 and 90`),
        check("discounts_target", sql`${t.target} in ('tbc', 'subscriptions', 'all')`),
        check("discounts_months", sql`${t.months} is null or ${t.months} > 0`),
        check("discounts_max_uses", sql`${t.maxUses} is null or ${t.maxUses} > 0`),
    ],
);

// once per person. a checkout holds its use until it is paid or reserved_until passes
export const discountUses = pgTable(
    "discount_uses",
    {
        code: text("code")
            .notNull()
            .references(() => discounts.code, { onDelete: "restrict" }),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        // `sub:<id>`, the stripe session, or a random token while the session is being created
        reference: text("reference").notNull(),
        reservedUntil: timestamp("reserved_until", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.code, t.discordId] })],
);

// monthly, counted from created_at. resuming a paused one ends it and starts another row
export const subscriptions = pgTable(
    "subscriptions",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        planId: text("plan_id")
            .notNull()
            .references(() => plans.id, { onDelete: "restrict" }),
        serviceId: text("service_id")
            .notNull()
            .references(() => services.id, { onDelete: "restrict" }),
        // the price the user accepted, later changes to the plan don't touch it
        price: bigint("price", { mode: "number" }).notNull(),
        status: text("status", { enum: ["active", "past_due", "paused", "ended"] }).notNull(),
        // months paid so far
        periods: integer("periods").notNull(),
        // null: a gift that lasts forever
        periodEnd: timestamp("period_end", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
        // set: it doesn't renew, and ends at period_end
        cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
        endedAt: timestamp("ended_at", { withTimezone: true }),
        // gifts cost nothing and never renew
        gift: boolean("gift").notNull().default(false),
        discountCode: text("discount_code").references(() => discounts.code, { onDelete: "restrict" }),
        discountPrice: bigint("discount_price", { mode: "number" }),
        // months at the discounted price, null: all of them
        discountPeriods: integer("discount_periods"),
    },
    (t) => [
        check("subscriptions_status", sql`${t.status} in ('active', 'past_due', 'paused', 'ended')`),
        check("subscriptions_price_positive", sql`(${t.gift} and ${t.price} = 0) or (not ${t.gift} and ${t.price} > 0)`),
        check("subscriptions_forever_gift", sql`${t.gift} or ${t.periodEnd} is not null`),
        check("subscriptions_discount", sql`(${t.discountCode} is null) = (${t.discountPrice} is null) and (${t.discountPrice} is null or ${t.discountPrice} > 0)`),
        check("subscriptions_periods_positive", sql`${t.periods} > 0`),
        check("subscriptions_ended", sql`(${t.status} = 'ended') = (${t.endedAt} is not null)`),
        uniqueIndex("subscriptions_live_uq").on(t.discordId, t.serviceId).where(sql`${t.status} <> 'ended'`),
        index("subscriptions_due_idx").on(t.periodEnd).where(sql`${t.status} in ('active', 'past_due')`),
        index("subscriptions_plan_idx").on(t.planId),
    ],
);

// the code is the secret of the link /gift/<code>. direct gifts are created already claimed
export const gifts = pgTable(
    "gifts",
    {
        code: text("code").primaryKey(),
        planId: text("plan_id")
            .notNull()
            .references(() => plans.id, { onDelete: "restrict" }),
        // who can open it, null: the first one who does. no foreign key, they may not have an account yet
        recipient: text("recipient"),
        // both null: forever
        months: integer("months"),
        until: timestamp("until", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        claimedBy: text("claimed_by").references(() => users.discordId, { onDelete: "restrict" }),
        claimedAt: timestamp("claimed_at", { withTimezone: true }),
        subscriptionId: bigint("subscription_id", { mode: "number" }).references(() => subscriptions.id, { onDelete: "restrict" }),
        revokedAt: timestamp("revoked_at", { withTimezone: true }),
    },
    (t) => [
        check("gifts_code", sql`${t.code} ~ '^[A-Za-z0-9_-]{22}$'`),
        check("gifts_recipient", sql`${t.recipient} is null or ${t.recipient} ~ '^[0-9]{17,20}$'`),
        check("gifts_duration", sql`(${t.months} is null or ${t.until} is null) and (${t.months} is null or ${t.months} > 0)`),
        check("gifts_claimed", sql`(${t.claimedBy} is null) = (${t.claimedAt} is null) and (${t.claimedBy} is null) = (${t.subscriptionId} is null)`),
        index("gifts_created_idx").on(t.createdAt),
    ],
);

// community xp, the level comes from it (tbc/levels.ts)
export const community = pgTable(
    "community",
    {
        discordId: text("discord_id")
            .primaryKey()
            .references(() => users.discordId, { onDelete: "restrict" }),
        xp: bigint("xp", { mode: "number" }).notNull().default(0),
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [check("community_xp_non_negative", sql`${t.xp} >= 0`)],
);

// xp ledger, append-only like the TBC one (triggers in migration 0006)
export const xpEvents = pgTable(
    "xp_events",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        delta: bigint("delta", { mode: "number" }).notNull(),
        xpAfter: bigint("xp_after", { mode: "number" }).notNull(),
        reason: text("reason").notNull(),
        reference: text("reference").notNull(),
        actor: text("actor").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("xp_events_delta_nonzero", sql`${t.delta} <> 0`),
        check("xp_events_after_non_negative", sql`${t.xpAfter} >= 0`),
        check("xp_events_reason_len", sql`char_length(${t.reason}) between 1 and 64`),
        check("xp_events_reference_len", sql`char_length(${t.reference}) between 1 and 160`),
        check("xp_events_actor_len", sql`char_length(${t.actor}) between 1 and 64`),
        uniqueIndex("xp_events_user_reference_uq").on(t.discordId, t.reference),
        index("xp_events_user_idx").on(t.discordId, t.id),
    ],
);

// messages waiting to be sent by discord, and what happened with them
export const notices = pgTable(
    "notices",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        kind: text("kind").notNull(),
        reference: text("reference").notNull(),
        text: text("text").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        attempts: integer("attempts").notNull().default(0),
        retryAt: timestamp("retry_at", { withTimezone: true }),
        doneAt: timestamp("done_at", { withTimezone: true }),
        result: text("result"),
    },
    (t) => [
        check("notices_kind", sql`${t.kind} in ('renewal', 'paused', 'level')`),
        check("notices_result", sql`${t.result} in ('sent', 'blocked', 'failed')`),
        check("notices_text_len", sql`char_length(${t.text}) between 1 and 1000`),
        uniqueIndex("notices_user_reference_uq").on(t.discordId, t.reference),
        index("notices_waiting_idx").on(t.id).where(sql`${t.doneAt} is null`),
    ],
);
