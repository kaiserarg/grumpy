-- A page that a model wrote from the memory. The memory stays the truth: this keeps the question and what was cited, so
-- it can tell when a fact under it has changed.
CREATE TABLE views (
	id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	question TEXT NOT NULL, model TEXT NOT NULL DEFAULT 'auto', -- what was asked, and of whom
	title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
	facts TEXT NOT NULL DEFAULT '[]', -- what the body cites: [{ n, id, claim, state }]
	offered TEXT NOT NULL DEFAULT '[]', -- ids of all pieces the model was given
	written_by TEXT, error TEXT, saved INTEGER NOT NULL DEFAULT 0,
	asked_at TEXT NOT NULL, made_at TEXT
) STRICT;
CREATE INDEX views_project ON views (project, asked_at);
