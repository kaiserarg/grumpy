-- A landing also runs before a person's look ("land" 0: only check), and without a task when the person's own
-- commits have to be joined with work that landed beside them. Nothing has written to this table yet.
DROP TABLE landings;
CREATE TABLE landings (
	id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	task INTEGER REFERENCES tasks(id) ON DELETE CASCADE, run TEXT,
	land INTEGER NOT NULL DEFAULT 1,
	state TEXT NOT NULL CHECK (state IN ('waiting', 'checking', 'passed', 'landed', 'failed', 'stopped')),
	reason TEXT, -- why it failed: conflict, setup, checks, time, git
	output TEXT NOT NULL DEFAULT '', note TEXT,
	onto TEXT, head TEXT, sha TEXT, checks TEXT, -- what was merged into what, the result, and the command it passed
	created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT
) STRICT;
CREATE INDEX landings_task ON landings (task, id);

ALTER TABLE projects ADD COLUMN network INTEGER NOT NULL DEFAULT 0; -- may commands use the network?
ALTER TABLE projects ADD COLUMN check_minutes INTEGER NOT NULL DEFAULT 20;
ALTER TABLE projects ADD COLUMN note TEXT; -- what a person should know, such as changes in their folder

ALTER TABLE tasks ADD COLUMN feedback TEXT; -- what the next run is told first
ALTER TABLE tasks ADD COLUMN returned INTEGER NOT NULL DEFAULT 0; -- times its work failed to land, since a person last stepped in
ALTER TABLE tasks ADD COLUMN failures INTEGER NOT NULL DEFAULT 0; -- times a run broke, likewise
ALTER TABLE tasks ADD COLUMN retry_at TEXT;
CREATE INDEX tasks_column ON tasks (project, state, rank);
