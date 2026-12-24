CREATE TABLE "community" (
	"discord_id" text PRIMARY KEY NOT NULL,
	"xp" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_xp_non_negative" CHECK ("community"."xp" >= 0)
);
--> statement-breakpoint
CREATE TABLE "discount_uses" (
	"code" text NOT NULL,
	"discord_id" text NOT NULL,
	"reference" text NOT NULL,
	"reserved_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_uses_code_discord_id_pk" PRIMARY KEY("code","discord_id")
);
--> statement-breakpoint
CREATE TABLE "discounts" (
	"code" text PRIMARY KEY NOT NULL,
	"percent" integer NOT NULL,
	"target" text NOT NULL,
	"plan_id" text,
	"months" integer,
	"max_uses" integer,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "discounts_code" CHECK ("discounts"."code" ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
	CONSTRAINT "discounts_percent" CHECK ("discounts"."percent" between 1 and 90),
	CONSTRAINT "discounts_target" CHECK ("discounts"."target" in ('tbc', 'subscriptions', 'all')),
	CONSTRAINT "discounts_months" CHECK ("discounts"."months" is null or "discounts"."months" > 0),
	CONSTRAINT "discounts_max_uses" CHECK ("discounts"."max_uses" is null or "discounts"."max_uses" > 0)
);
--> statement-breakpoint
CREATE TABLE "gifts" (
	"code" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"recipient" text,
	"months" integer,
	"until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"subscription_id" bigint,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "gifts_code" CHECK ("gifts"."code" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "gifts_recipient" CHECK ("gifts"."recipient" is null or "gifts"."recipient" ~ '^[0-9]{17,20}$'),
	CONSTRAINT "gifts_duration" CHECK (("gifts"."months" is null or "gifts"."until" is null) and ("gifts"."months" is null or "gifts"."months" > 0)),
	CONSTRAINT "gifts_claimed" CHECK (("gifts"."claimed_by" is null) = ("gifts"."claimed_at" is null) and ("gifts"."claimed_by" is null) = ("gifts"."subscription_id" is null))
);
--> statement-breakpoint
CREATE TABLE "xp_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"discord_id" text NOT NULL,
	"delta" bigint NOT NULL,
	"xp_after" bigint NOT NULL,
	"reason" text NOT NULL,
	"reference" text NOT NULL,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "xp_events_delta_nonzero" CHECK ("xp_events"."delta" <> 0),
	CONSTRAINT "xp_events_after_non_negative" CHECK ("xp_events"."xp_after" >= 0),
	CONSTRAINT "xp_events_reason_len" CHECK (char_length("xp_events"."reason") between 1 and 64),
	CONSTRAINT "xp_events_reference_len" CHECK (char_length("xp_events"."reference") between 1 and 160),
	CONSTRAINT "xp_events_actor_len" CHECK (char_length("xp_events"."actor") between 1 and 64)
);
--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_price_positive";--> statement-breakpoint
ALTER TABLE "subscriptions" ALTER COLUMN "period_end" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "can_xp" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "max_xp" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "gift" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "discount_code" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "discount_price" bigint;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "discount_periods" integer;--> statement-breakpoint
ALTER TABLE "community" ADD CONSTRAINT "community_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_uses" ADD CONSTRAINT "discount_uses_code_discounts_code_fk" FOREIGN KEY ("code") REFERENCES "public"."discounts"("code") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_uses" ADD CONSTRAINT "discount_uses_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_claimed_by_users_discord_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gifts_created_idx" ON "gifts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "xp_events_user_reference_uq" ON "xp_events" USING btree ("discord_id","reference");--> statement-breakpoint
CREATE INDEX "xp_events_user_idx" ON "xp_events" USING btree ("discord_id","id");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_discount_code_discounts_code_fk" FOREIGN KEY ("discount_code") REFERENCES "public"."discounts"("code") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_max_xp_non_negative" CHECK ("services"."max_xp" >= 0);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_forever_gift" CHECK ("subscriptions"."gift" or "subscriptions"."period_end" is not null);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_discount" CHECK (("subscriptions"."discount_code" is null) = ("subscriptions"."discount_price" is null) and ("subscriptions"."discount_price" is null or "subscriptions"."discount_price" > 0));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_price_positive" CHECK (("subscriptions"."gift" and "subscriptions"."price" = 0) or (not "subscriptions"."gift" and "subscriptions"."price" > 0));--> statement-breakpoint
-- same protection as the TBC ledger (0001 and 0002)
CREATE FUNCTION "xp_events_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'xp_events es de solo añadir';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "xp_events_no_update_delete" BEFORE UPDATE OR DELETE ON "xp_events" FOR EACH ROW EXECUTE FUNCTION "xp_events_immutable"();
--> statement-breakpoint
CREATE TRIGGER "xp_events_no_truncate" BEFORE TRUNCATE ON "xp_events" FOR EACH STATEMENT EXECUTE FUNCTION "xp_events_immutable"();
--> statement-breakpoint
ALTER TABLE "xp_events" ENABLE ALWAYS TRIGGER "xp_events_no_update_delete";
--> statement-breakpoint
ALTER TABLE "xp_events" ENABLE ALWAYS TRIGGER "xp_events_no_truncate";
