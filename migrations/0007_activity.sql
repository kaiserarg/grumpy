-- Rows only name people by id, so deleting an account leaves no personal data here.
-- user_id is NULL when the app itself did it, such as a change that came from Stripe.
CREATE TABLE activity (
	id INTEGER PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	user_id TEXT,
	action TEXT NOT NULL,
	details TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE INDEX activity_workspace ON activity(workspace_id, id);
