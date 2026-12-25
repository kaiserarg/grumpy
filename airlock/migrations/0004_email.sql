-- The address this person proved is theirs. Confirmed means it equals email, so changing email un-confirms it.
ALTER TABLE users ADD COLUMN confirmed_email TEXT;

-- id is the SHA-256 of the token in the link. The link stops working when the person's email changes.
CREATE TABLE email_tokens (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	email TEXT NOT NULL,
	purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'confirm')),
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX email_tokens_user ON email_tokens(user_id, purpose);
CREATE INDEX email_tokens_expiry ON email_tokens(expires_at);

-- Every message the app wants to send. They stay waiting while no email provider is set up.
CREATE TABLE outbox (
	id TEXT PRIMARY KEY,
	to_email TEXT NOT NULL,
	subject TEXT NOT NULL,
	text TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'failed')),
	attempts INTEGER NOT NULL DEFAULT 0,
	error TEXT,
	-- The person whose action sent it, when it goes to someone else.
	sent_by TEXT REFERENCES users(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL,
	sent_at INTEGER,
	next_try_at INTEGER NOT NULL,
	-- After this the message is no use any more, such as a link that has expired.
	send_before INTEGER NOT NULL
);
CREATE INDEX outbox_created ON outbox(created_at);
CREATE INDEX outbox_waiting ON outbox(next_try_at) WHERE status = 'waiting';
CREATE INDEX outbox_sent_by ON outbox(sent_by, created_at);
