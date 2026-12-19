CREATE TABLE "purchases" (
	"session_id" text PRIMARY KEY NOT NULL,
	"payment_intent" text NOT NULL,
	"discord_id" text NOT NULL,
	"cents" integer NOT NULL,
	"tbc" bigint NOT NULL,
	"to_recover" bigint DEFAULT 0 NOT NULL,
	"recovered" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchases_positive" CHECK ("purchases"."cents" > 0 and "purchases"."tbc" > 0),
	CONSTRAINT "purchases_recover_range" CHECK ("purchases"."to_recover" between 0 and "purchases"."tbc" and "purchases"."recovered" between 0 and "purchases"."tbc")
);
--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_payment_intent_uq" ON "purchases" USING btree ("payment_intent");--> statement-breakpoint
CREATE INDEX "purchases_user_idx" ON "purchases" USING btree ("discord_id","created_at");