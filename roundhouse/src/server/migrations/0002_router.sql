-- The conversation or agent's run a call belongs to.
ALTER TABLE ledger ADD COLUMN thread TEXT;
CREATE INDEX ledger_thread ON ledger (thread, id) WHERE thread IS NOT NULL;
CREATE INDEX ledger_decision ON ledger (json_extract(decision, '$.id')) WHERE decision IS NOT NULL;
CREATE UNIQUE INDEX route_feedback_once ON route_feedback (ledger, signal);
