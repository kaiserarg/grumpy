-- An authenticator app as a second step after the password.
CREATE TABLE two_step (
	user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	-- The app needs this to check codes, so unlike a password it can't be stored as a hash.
	secret TEXT NOT NULL,
	-- Empty while the person is setting it up: until then it isn't asked for.
	enabled_at INTEGER,
	-- The 30 seconds the last used code was for. Only later codes work, so each works once.
	last_step INTEGER NOT NULL DEFAULT 0
);

-- id is the SHA-256 of the code. A used one is deleted.
CREATE TABLE recovery_codes (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

-- Someone who gave the right password and still owes the code. id is the SHA-256 of a token.
CREATE TABLE half_sign_ins (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL
);
CREATE INDEX half_sign_ins_user ON half_sign_ins(user_id);
