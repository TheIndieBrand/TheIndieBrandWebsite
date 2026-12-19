CREATE TABLE "users" (
	"discord_id" text PRIMARY KEY NOT NULL,
	"tbc" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_discord_id_snowflake" CHECK ("users"."discord_id" ~ '^[0-9]{17,20}$'),
	CONSTRAINT "users_tbc_non_negative" CHECK ("users"."tbc" >= 0)
);
