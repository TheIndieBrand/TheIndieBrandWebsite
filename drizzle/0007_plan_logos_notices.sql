CREATE TABLE "notices" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"discord_id" text NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"result" text,
	CONSTRAINT "notices_kind" CHECK ("notices"."kind" in ('renewal', 'paused', 'level')),
	CONSTRAINT "notices_result" CHECK ("notices"."result" in ('sent', 'blocked', 'failed')),
	CONSTRAINT "notices_text_len" CHECK (char_length("notices"."text") between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "logo" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "logo_type" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "logo_hash" text;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notices_user_reference_uq" ON "notices" USING btree ("discord_id","reference");--> statement-breakpoint
CREATE INDEX "notices_waiting_idx" ON "notices" USING btree ("id") WHERE "notices"."done_at" is null;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_logo_whole" CHECK (num_nulls("plans"."logo", "plans"."logo_type", "plans"."logo_hash") in (0, 3));--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_logo_len" CHECK (char_length("plans"."logo") <= 65536);--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_logo_type" CHECK ("plans"."logo_type" in ('image/png', 'image/jpeg', 'image/webp'));