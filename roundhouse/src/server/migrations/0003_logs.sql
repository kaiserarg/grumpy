-- How far each session log of Claude Code and Codex was read.
CREATE TABLE log_files (
	path TEXT PRIMARY KEY, source TEXT NOT NULL CHECK (source IN ('claude-code', 'codex')),
	inode TEXT NOT NULL, -- another file under the same name is read from its start
	size INTEGER NOT NULL, offset INTEGER NOT NULL, -- up to the last whole line that was read
	state TEXT NOT NULL DEFAULT '{}', -- what later lines need from earlier ones: model, folder, totals. Never text
	thread TEXT, root TEXT, -- Codex: a fork repeats its parent's lines, so both count under the first one's id
	read_at TEXT NOT NULL
) STRICT;
CREATE INDEX log_files_thread ON log_files (thread);
