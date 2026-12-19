CREATE TABLE "service_keys" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"service_id" text NOT NULL,
	"key_hash" text NOT NULL,
	"hint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	CONSTRAINT "service_keys_hash_hex" CHECK ("service_keys"."key_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"can_read" boolean DEFAULT false NOT NULL,
	"can_charge" boolean DEFAULT false NOT NULL,
	"can_credit" boolean DEFAULT false NOT NULL,
	"max_charge" bigint,
	"max_credit" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "services_id_slug" CHECK ("services"."id" ~ '^[a-z0-9][a-z0-9-]{1,31}$'),
	CONSTRAINT "services_name_len" CHECK (char_length("services"."name") between 1 and 64),
	CONSTRAINT "services_max_charge_pos" CHECK ("services"."max_charge" is null or "services"."max_charge" > 0),
	CONSTRAINT "services_max_credit_non_negative" CHECK ("services"."max_credit" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tbc_transactions" ADD COLUMN "actor" text;--> statement-breakpoint
ALTER TABLE "service_keys" ADD CONSTRAINT "service_keys_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "service_keys_hash_uq" ON "service_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "service_keys_service_idx" ON "service_keys" USING btree ("service_id");--> statement-breakpoint
ALTER TABLE "tbc_transactions" ADD CONSTRAINT "tbc_tx_actor_len" CHECK ("tbc_transactions"."actor" is null or char_length("tbc_transactions"."actor") between 1 and 64);