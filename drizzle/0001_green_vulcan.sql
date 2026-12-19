CREATE TABLE "tbc_transactions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"discord_id" text NOT NULL,
	"delta" bigint NOT NULL,
	"balance_after" bigint NOT NULL,
	"reason" text NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tbc_tx_delta_nonzero" CHECK ("tbc_transactions"."delta" <> 0),
	CONSTRAINT "tbc_tx_balance_non_negative" CHECK ("tbc_transactions"."balance_after" >= 0),
	CONSTRAINT "tbc_tx_reason_len" CHECK (char_length("tbc_transactions"."reason") between 1 and 64),
	CONSTRAINT "tbc_tx_reference_len" CHECK ("tbc_transactions"."reference" is null or char_length("tbc_transactions"."reference") between 1 and 128)
);
--> statement-breakpoint
ALTER TABLE "tbc_transactions" ADD CONSTRAINT "tbc_transactions_discord_id_users_discord_id_fk" FOREIGN KEY ("discord_id") REFERENCES "public"."users"("discord_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tbc_tx_user_created_idx" ON "tbc_transactions" USING btree ("discord_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tbc_tx_user_reference_uq" ON "tbc_transactions" USING btree ("discord_id","reference") WHERE "tbc_transactions"."reference" is not null;
--> statement-breakpoint
-- El libro de movimientos no se corrige ni se borra: un error se compensa con un movimiento nuevo.
CREATE FUNCTION "tbc_tx_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'tbc_transactions es de solo añadir: no se puede % una fila', lower(TG_OP);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "tbc_tx_no_update_delete" BEFORE UPDATE OR DELETE ON "tbc_transactions" FOR EACH ROW EXECUTE FUNCTION "tbc_tx_immutable"();
