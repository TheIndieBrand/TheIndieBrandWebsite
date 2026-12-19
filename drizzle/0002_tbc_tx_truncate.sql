-- El trigger de 0001 es por fila, así que TRUNCATE (también `TRUNCATE users CASCADE`) vaciaba el
-- libro sin dispararlo, y con `session_replication_role = replica` los triggers normales no se ejecutan.
-- Aquí se añade un trigger de sentencia para TRUNCATE y ambos se marcan ENABLE ALWAYS.
-- Lo que queda: el dueño de la tabla o un superusuario pueden desactivar o borrar el trigger;
-- contra eso solo protegen los permisos (ver server/README.md, «Permisos de PostgreSQL»).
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
