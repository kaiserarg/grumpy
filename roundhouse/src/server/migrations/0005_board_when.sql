-- When agents may start on a project: any, spare, or two times such as 22:00-07:00.
ALTER TABLE projects ADD COLUMN starts TEXT NOT NULL DEFAULT 'any';

-- Tasks that come back. Each time it is due, a new task is made from it.
CREATE TABLE repeats (
	id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	title TEXT NOT NULL, done_when TEXT NOT NULL DEFAULT '',
	days TEXT NOT NULL, -- 1 is Monday: 12345 on weekdays
	at TEXT NOT NULL, -- on the person's clock: 02:30
	enabled INTEGER NOT NULL DEFAULT 1,
	next_at TEXT NOT NULL,
	last_task INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
	created_at TEXT NOT NULL
) STRICT;
CREATE INDEX repeats_due ON repeats (next_at) WHERE enabled = 1;
