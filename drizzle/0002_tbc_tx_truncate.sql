-- the 0001 trigger is per row, so TRUNCATE (and `session_replication_role = replica`) skipped it
-- the table owner or a superuser can still drop it, only permissions protect from that (see src/server/README.md)
CREATE OR REPLACE FUNCTION "tbc_tx_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'TRUNCATE' THEN
		RAISE EXCEPTION 'tbc_transactions es de solo añadir: no se puede vaciar';
	END IF;
	RAISE EXCEPTION 'tbc_transactions es de solo añadir: no se puede % una fila', lower(TG_OP);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "tbc_tx_no_truncate" BEFORE TRUNCATE ON "tbc_transactions" FOR EACH STATEMENT EXECUTE FUNCTION "tbc_tx_immutable"();
--> statement-breakpoint
ALTER TABLE "tbc_transactions" ENABLE ALWAYS TRIGGER "tbc_tx_no_update_delete";
--> statement-breakpoint
ALTER TABLE "tbc_transactions" ENABLE ALWAYS TRIGGER "tbc_tx_no_truncate";
