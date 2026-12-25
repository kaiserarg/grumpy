-- What people wrote to the business owner on /contact.
CREATE TABLE support_messages (
	id TEXT PRIMARY KEY,
	-- Who was signed in. Without one, nobody has checked that the email is the writer's.
	user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
	email TEXT NOT NULL,
	text TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	done_at INTEGER
);
CREATE INDEX support_messages_created ON support_messages(created_at);
CREATE INDEX support_messages_user ON support_messages(user_id);
CREATE INDEX support_messages_done ON support_messages(done_at) WHERE done_at IS NOT NULL;
