CREATE TABLE servers (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	-- Null until its connector has enrolled.
	public_key TEXT,
	-- JSON of ServerInfo, as the connector last told it.
	about TEXT,
	-- JSON of Policy, or null to use the workspace's.
	policy TEXT,
	created_at INTEGER NOT NULL,
	enrolled_at INTEGER,
	last_seen_at INTEGER
);
CREATE INDEX servers_workspace ON servers(workspace_id);

-- id is the SHA-256 of the code.
CREATE TABLE enrollments (
	id TEXT PRIMARY KEY,
	server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL
);

CREATE TABLE devices (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	public_key TEXT NOT NULL,
	key_id TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	UNIQUE (workspace_id, key_id)
);

-- id is the SHA-256 of the token.
CREATE TABLE agent_tokens (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	-- JSON list of server ids, or null for all.
	server_ids TEXT,
	created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	last_used_at INTEGER
);
CREATE INDEX agent_tokens_workspace ON agent_tokens(workspace_id);

-- The workspace's rules. A workspace without a row has the defaults: looking runs, changes wait.
CREATE TABLE policies (
	workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
	policy TEXT NOT NULL,
	updated_by TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);
