ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
-- Sessions last 30 days, so their start is known.
UPDATE sessions SET created_at = expires_at - 2592000000, last_seen_at = expires_at - 2592000000;
