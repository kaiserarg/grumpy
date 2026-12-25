-- The id an app got its answer under. Claude Code writes it in its log too, so what went through the hub counts once.
ALTER TABLE ledger ADD COLUMN answer TEXT;
CREATE INDEX ledger_answer ON ledger (answer) WHERE answer IS NOT NULL;
