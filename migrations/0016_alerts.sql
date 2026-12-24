-- Browsers that get an alert when a change waits for a person.
-- id is the SHA-256 of the workspace's id and the endpoint. An alert ends with the session that asked for
-- it, so a phone that was signed out from elsewhere learns nothing more.
CREATE TABLE alerts (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
	-- The address at the browser maker's push service, and the browser's keys that alerts are encrypted for.
	endpoint TEXT NOT NULL,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	-- The app's own address, which push services want to know.
	origin TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE INDEX alerts_workspace ON alerts(workspace_id, user_id);
CREATE INDEX alerts_user ON alerts(user_id);
CREATE INDEX alerts_session ON alerts(session_id);

-- The one key pair that proves to push services that alerts are ours. Made at the first use. Whoever has
-- it still needs a browser's endpoint and keys to send it anything, and can approve nothing with it.
CREATE TABLE alert_key (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	public_key TEXT NOT NULL,
	private_key TEXT NOT NULL
);
