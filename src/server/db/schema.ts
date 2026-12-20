import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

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
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        disabledAt: timestamp("disabled_at", { withTimezone: true }),
    },
    (t) => [
        check("services_id_slug", sql`${t.id} ~ '^[a-z0-9][a-z0-9-]{1,31}$'`),
        check("services_name_len", sql`char_length(${t.name}) between 1 and 64`),
        check("services_max_charge_pos", sql`${t.maxCharge} is null or ${t.maxCharge} > 0`),
        check("services_max_credit_non_negative", sql`${t.maxCredit} >= 0`),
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
    },
    (t) => [
        check("plans_id_slug", sql`${t.id} ~ '^[a-z0-9][a-z0-9-]{1,47}$'`),
        check("plans_name_len", sql`char_length(${t.name}) between 1 and 48`),
        check("plans_description_len", sql`char_length(${t.description}) <= 280`),
        check("plans_price_positive", sql`${t.price} > 0`),
        index("plans_service_idx").on(t.serviceId),
    ],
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
        periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
        // set: it doesn't renew, and ends at period_end
        cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
        endedAt: timestamp("ended_at", { withTimezone: true }),
    },
    (t) => [
        check("subscriptions_status", sql`${t.status} in ('active', 'past_due', 'paused', 'ended')`),
        check("subscriptions_price_positive", sql`${t.price} > 0`),
        check("subscriptions_periods_positive", sql`${t.periods} > 0`),
        check("subscriptions_ended", sql`(${t.status} = 'ended') = (${t.endedAt} is not null)`),
        uniqueIndex("subscriptions_live_uq").on(t.discordId, t.serviceId).where(sql`${t.status} <> 'ended'`),
        index("subscriptions_due_idx").on(t.periodEnd).where(sql`${t.status} in ('active', 'past_due')`),
        index("subscriptions_plan_idx").on(t.planId),
    ],
);
