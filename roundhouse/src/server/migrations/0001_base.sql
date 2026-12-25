CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE providers (
	id TEXT PRIMARY KEY, name TEXT NOT NULL,
	protocol TEXT NOT NULL CHECK (protocol IN ('anthropic', 'openai')),
	base_url TEXT NOT NULL,
	local INTEGER NOT NULL DEFAULT 0, needs_key INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
	key_sealed TEXT, -- secrets.ts seals and opens it
	health TEXT NOT NULL DEFAULT 'unknown', health_note TEXT, checked_at TEXT
) STRICT;

CREATE TABLE models (
	id TEXT PRIMARY KEY, provider TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
	name TEXT NOT NULL, label TEXT NOT NULL,
	context INTEGER NOT NULL DEFAULT 8192, max_output INTEGER,
	images INTEGER NOT NULL DEFAULT 0, tools INTEGER NOT NULL DEFAULT 0, thinking INTEGER NOT NULL DEFAULT 0,
	price_input REAL, price_output REAL, price_cache_read REAL, price_cache_write REAL,
	tier INTEGER NOT NULL DEFAULT 2, enabled INTEGER NOT NULL DEFAULT 1, edited INTEGER NOT NULL DEFAULT 0,
	seen_at TEXT NOT NULL
) STRICT;

CREATE TABLE conversations (
	id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL DEFAULT 'auto',
	private INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE messages (
	id INTEGER PRIMARY KEY, conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	body TEXT NOT NULL, -- a shared/llm.ts Message
	decision TEXT, ledger INTEGER, error TEXT, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX messages_conversation ON messages (conversation, id);

-- One row per model call. Never updated after it is finished.
CREATE TABLE ledger (
	id INTEGER PRIMARY KEY, at TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT 'hub', -- hub, or the log it was read from: claude-code, codex
	source_ref TEXT, -- the log's own id for it, so reading a log twice adds nothing
	model TEXT NOT NULL, provider TEXT NOT NULL,
	who_type TEXT NOT NULL, who_id TEXT NOT NULL, project TEXT,
	kind TEXT, mode TEXT, decision TEXT,
	input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
	cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
	cost REAL NOT NULL DEFAULT 0, -- dollars. For a subscription: what it would have cost
	paid INTEGER NOT NULL DEFAULT 1, -- 0 when a subscription or this machine covered it
	first_ms INTEGER, total_ms INTEGER,
	status TEXT NOT NULL, error TEXT,
	UNIQUE (source, source_ref)
) STRICT;
CREATE INDEX ledger_at ON ledger (at);
CREATE INDEX ledger_model ON ledger (model, at);

CREATE TABLE quotas (
	id TEXT PRIMARY KEY, label TEXT NOT NULL,
	scope_type TEXT NOT NULL CHECK (scope_type IN ('all', 'provider', 'model', 'project', 'app', 'source')), scope_id TEXT,
	unit TEXT NOT NULL CHECK (unit IN ('dollars', 'tokens', 'requests')), amount REAL NOT NULL,
	span TEXT NOT NULL CHECK (span IN ('minute', '5h', 'day', 'week', 'month')),
	anchor TEXT, -- when a window is known to start; else day, week and month follow the calendar, 5h is rolling
	hard INTEGER NOT NULL DEFAULT 1, reported INTEGER NOT NULL DEFAULT 0, -- 1: a provider's headers told us
	reported_left REAL, reported_reset TEXT, enabled INTEGER NOT NULL DEFAULT 1
) STRICT;

-- How well each model does at each kind of work for this person: a Beta distribution.
CREATE TABLE route_stats (
	model TEXT NOT NULL, kind TEXT NOT NULL, good REAL NOT NULL DEFAULT 0, bad REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL, PRIMARY KEY (model, kind)
) STRICT;
CREATE TABLE route_feedback (
	id INTEGER PRIMARY KEY, ledger INTEGER NOT NULL, signal TEXT NOT NULL, weight REAL NOT NULL, at TEXT NOT NULL
) STRICT;

CREATE TABLE apps (
	id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_hint TEXT NOT NULL,
	mode TEXT, private INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, used_at TEXT
) STRICT;

CREATE TABLE engines (
	id TEXT PRIMARY KEY, name TEXT NOT NULL, recipe TEXT NOT NULL, repo TEXT NOT NULL,
	follow TEXT NOT NULL, -- branch:master, tag:b* or commit:SHA
	auto_build INTEGER NOT NULL DEFAULT 0, auto_promote INTEGER NOT NULL DEFAULT 0,
	current_build TEXT, upstream_sha TEXT, upstream_at TEXT, checked_at TEXT, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE builds (
	id TEXT PRIMARY KEY, engine TEXT NOT NULL REFERENCES engines(id) ON DELETE CASCADE,
	sha TEXT NOT NULL, label TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('queued', 'building', 'trying', 'ready', 'failed', 'removed')),
	path TEXT, trial TEXT, error TEXT, started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL,
	UNIQUE (engine, sha)
) STRICT;
CREATE TABLE local_files (
	id TEXT PRIMARY KEY, repo TEXT, file TEXT NOT NULL, path TEXT NOT NULL, bytes INTEGER NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('downloading', 'ready', 'failed')), got INTEGER NOT NULL DEFAULT 0, error TEXT,
	engine TEXT REFERENCES engines(id) ON DELETE SET NULL, pinned_build TEXT, args TEXT NOT NULL DEFAULT '[]',
	context INTEGER, meta TEXT, created_at TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
	id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, target TEXT NOT NULL DEFAULT 'main',
	checks TEXT NOT NULL DEFAULT '', setup TEXT NOT NULL DEFAULT '', brief TEXT NOT NULL DEFAULT '',
	agents INTEGER NOT NULL DEFAULT 0, -- how many may work at once. 0: paused
	worker TEXT NOT NULL DEFAULT 'hub', model TEXT NOT NULL DEFAULT 'auto', review INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL
) STRICT;
CREATE TABLE tasks (
	id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, number INTEGER NOT NULL,
	title TEXT NOT NULL, done_when TEXT NOT NULL DEFAULT '',
	state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('idea', 'ready', 'working', 'review', 'landed')),
	priority INTEGER NOT NULL DEFAULT 2, rank REAL NOT NULL DEFAULT 0, stuck TEXT,
	worker TEXT, model TEXT, branch TEXT, base_sha TEXT, landed_sha TEXT,
	made_by TEXT NOT NULL DEFAULT 'person', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
	UNIQUE (project, number)
) STRICT;
CREATE TABLE task_needs (
	task INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	needs INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, PRIMARY KEY (task, needs)
) STRICT;
-- One attempt at a task by one agent. The claim is the run with ended_at null, and there is at most one.
CREATE TABLE runs (
	id TEXT PRIMARY KEY, task INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	agent TEXT NOT NULL, worker TEXT NOT NULL, model TEXT, worktree TEXT,
	started_at TEXT NOT NULL, beat_at TEXT NOT NULL, ended_at TEXT,
	result TEXT, note TEXT, session TEXT, tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX one_claim ON runs (task) WHERE ended_at IS NULL;
CREATE TABLE run_events (
	id INTEGER PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, at TEXT NOT NULL, body TEXT NOT NULL
) STRICT;
CREATE INDEX run_events_run ON run_events (run, id);
CREATE TABLE landings (
	id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	task INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, run TEXT,
	state TEXT NOT NULL CHECK (state IN ('waiting', 'checking', 'landed', 'failed')),
	output TEXT, sha TEXT, created_at TEXT NOT NULL, ended_at TEXT
) STRICT;
CREATE TABLE agent_messages (
	id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	sender TEXT NOT NULL, receiver TEXT, -- null: everyone on the project
	task INTEGER, text TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE TABLE approvals (
	id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
	command TEXT NOT NULL, why TEXT, state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'yes', 'no', 'always')),
	at TEXT NOT NULL, answered_at TEXT
) STRICT;
