import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * Usuarios de la web. Solo se guarda lo imprescindible: el id de Discord y el
 * saldo de TBC. Nombre y avatar se piden en vivo al LoginServer.
 */
export const users = pgTable(
    "users",
    {
        /** Snowflake de Discord como texto (cabe en bigint, pero el texto evita sorpresas en JS). */
        discordId: text("discord_id").primaryKey(),
        /** Saldo de TBC. bigint en la base de datos, número en JS (seguro hasta 2^53). */
        tbc: bigint("tbc", { mode: "number" }).notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        /**
         * Pensada para cuando cambien los datos del usuario (p. ej. el saldo), no con cada
         * visita. Hoy nadie escribe tbc: quien lo haga debe poner updated_at = now().
         */
        updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
        /** Última visita, con resolución de una hora para no escribir en cada petición. */
        lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
        check("users_discord_id_snowflake", sql`${t.discordId} ~ '^[0-9]{17,20}$'`),
        check("users_tbc_non_negative", sql`${t.tbc} >= 0`),
    ],
);

export type User = typeof users.$inferSelect;

/**
 * Libro de movimientos de TBC: cada cambio del saldo deja una fila que no se
 * modifica ni se borra (lo impiden los triggers de las migraciones 0001 y 0002, también ante TRUNCATE). `balance_after` permite reconstruir y auditar el saldo.
 * Se escribe solo con applyTbc (server/db/index.ts), en la misma transacción
 * que actualiza users.tbc, desde la API para servicios y el panel (server/tbc).
 * El usuario ve sus propios movimientos en /api/tbc/me.
 */
export const tbcTransactions = pgTable(
    "tbc_transactions",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        /** Variación del saldo: positiva suma, negativa resta. Nunca cero. */
        delta: bigint("delta", { mode: "number" }).notNull(),
        /** Saldo del usuario justo después de este movimiento. */
        balanceAfter: bigint("balance_after", { mode: "number" }).notNull(),
        /** Motivo corto y estable (por ejemplo "recompensa", "compra", "ajuste"). */
        reason: text("reason").notNull(),
        /**
         * Identificador externo opcional del hecho que originó el movimiento. Evita aplicar
         * dos veces el mismo (por ejemplo, un reintento): es único por usuario.
         */
        reference: text("reference"),
        /**
         * Quién hizo el movimiento: `svc:<id del servicio>`, `admin:<id de Discord>` o `stripe` (compras). Null en los
         * movimientos anteriores a la migración 0003 (el libro no admite UPDATE, así que no se rellenan).
         */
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

/**
 * Servicios de The Indie Brand que pueden leer o mover TBC con una clave (bots, paneles…).
 * No se borran: un servicio retirado se desactiva (`disabled_at`) y su historial sigue en el libro.
 */
export const services = pgTable(
    "services",
    {
        /** Identificador corto y estable, por ejemplo "nagatoro". Va en el libro como `svc:<id>`. */
        id: text("id").primaryKey(),
        name: text("name").notNull(),
        canRead: boolean("can_read").notNull().default(false),
        canCharge: boolean("can_charge").notNull().default(false),
        canCredit: boolean("can_credit").notNull().default(false),
        /** Máximo por cobro. Null = sin tope. */
        maxCharge: bigint("max_charge", { mode: "number" }),
        /** Máximo por abono. Obligatorio: sin él, un servicio comprometido podría crear TBC sin límite. */
        maxCredit: bigint("max_credit", { mode: "number" }).notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        /** Id de Discord del administrador que lo creó. */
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

/**
 * Claves de API de los servicios. Solo se guarda el SHA-256 de la clave (tiene 256 bits de azar,
 * así que no hace falta un hash lento) y una pista para reconocerla en el panel.
 * No se borran: se revocan.
 */
export const serviceKeys = pgTable(
    "service_keys",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        serviceId: text("service_id")
            .notNull()
            .references(() => services.id, { onDelete: "restrict" }),
        keyHash: text("key_hash").notNull(),
        /** Principio y final de la clave, p. ej. "tibk_Ab3x…9QzK". */
        hint: text("hint").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        createdBy: text("created_by").notNull(),
        /** Último uso, con resolución de unos minutos. */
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

/**
 * Compras de TBC con Stripe. Una fila por pago: que la sesión sea clave primaria es lo que impide
 * abonar dos veces. No se guardan datos de la tarjeta ni del pagador.
 */
export const purchases = pgTable(
    "purchases",
    {
        /** Sesión de Checkout (cs_…). */
        sessionId: text("session_id").primaryKey(),
        /** Pago (pi_…): con él llegan las devoluciones y reclamaciones. */
        paymentIntent: text("payment_intent").notNull(),
        discordId: text("discord_id")
            .notNull()
            .references(() => users.discordId, { onDelete: "restrict" }),
        cents: integer("cents").notNull(),
        tbc: bigint("tbc", { mode: "number" }).notNull(),
        /** TBC que hay que retirar por devoluciones o reclamaciones. */
        toRecover: bigint("to_recover", { mode: "number" }).notNull().default(0),
        /** TBC ya retirados. Si es menor que to_recover, el usuario se había gastado el resto. */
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
