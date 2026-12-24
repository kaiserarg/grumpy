-- Counts tries at something that must not be guessed. key is a SHA-256, so it holds no email or address.
CREATE TABLE tries (
	key TEXT PRIMARY KEY,
	count INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);

-- The daily clean-up finds expired rows with these.
CREATE INDEX tries_expiry ON tries(expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX invites_expiry ON invites(expires_at);
