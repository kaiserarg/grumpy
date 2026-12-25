ALTER TABLE engines ADD COLUMN previous_build TEXT;
ALTER TABLE engines ADD COLUMN upstream_label TEXT;
ALTER TABLE engines ADD COLUMN news TEXT; -- shared/engine.ts News
ALTER TABLE engines ADD COLUMN check_error TEXT;

-- The same commit can be there twice: built here, and as the project's own release.
CREATE TABLE builds_new (
	id TEXT PRIMARY KEY, engine TEXT NOT NULL REFERENCES engines(id) ON DELETE CASCADE,
	sha TEXT NOT NULL, label TEXT NOT NULL,
	origin TEXT NOT NULL DEFAULT 'source' CHECK (origin IN ('source', 'release')),
	state TEXT NOT NULL CHECK (state IN ('queued', 'building', 'trying', 'ready', 'failed', 'removed')),
	path TEXT, -- the folder that holds the programs
	bytes INTEGER NOT NULL DEFAULT 0,
	trial TEXT, error TEXT, started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL,
	UNIQUE (engine, sha, origin)
) STRICT;
INSERT INTO builds_new (id, engine, sha, label, state, path, trial, error, started_at, finished_at, created_at)
	SELECT id, engine, sha, label, state, path, trial, error, started_at, finished_at, created_at FROM builds;
DROP TABLE builds;
ALTER TABLE builds_new RENAME TO builds;
