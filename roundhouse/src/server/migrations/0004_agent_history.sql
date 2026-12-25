-- What the hub's own agent said and was told, word for word, so a run goes on after a restart.
-- Only added to. When a model's context is full, a new session starts and the old one goes.
CREATE TABLE agent_history (
	id INTEGER PRIMARY KEY, session TEXT NOT NULL,
	task INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	body TEXT NOT NULL -- a shared/llm.ts Message
) STRICT;
CREATE INDEX agent_history_session ON agent_history (session, id);
CREATE INDEX agent_history_task ON agent_history (task);
