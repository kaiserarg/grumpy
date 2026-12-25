-- Set while the person is suspended: they can't sign in, and their data stays.
ALTER TABLE users ADD COLUMN suspended_at INTEGER;
-- Kept here as well as on sessions, which disappear when someone signs out. 0 means never.
ALTER TABLE users ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
UPDATE users SET last_seen_at =
	coalesce((SELECT max(last_seen_at) FROM sessions WHERE sessions.user_id = users.id), 0);
CREATE INDEX users_created ON users(created_at);
CREATE INDEX users_last_seen ON users(last_seen_at);
CREATE INDEX workspaces_created ON workspaces(created_at);

-- What the business's admins did and looked at. Names people by id, like the activity table.
-- target is an id, or the text that was searched for.
CREATE TABLE admin_log (
	id INTEGER PRIMARY KEY,
	admin_id TEXT NOT NULL,
	action TEXT NOT NULL,
	target TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE INDEX admin_log_target ON admin_log(target, id);
