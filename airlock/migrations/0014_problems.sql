-- Crashes in people's browsers and requests that ended in a 500. The same one again only counts up.
-- Nothing here says who it happened to, and ids, tokens and email addresses are taken out first.
CREATE TABLE problems (
	-- SHA-256 of source, place and message.
	id TEXT PRIMARY KEY,
	source TEXT NOT NULL CHECK (source IN ('browser', 'server')),
	place TEXT NOT NULL,
	message TEXT NOT NULL,
	stack TEXT NOT NULL,
	count INTEGER NOT NULL DEFAULT 1,
	first_at INTEGER NOT NULL,
	last_at INTEGER NOT NULL,
	-- When an admin said it was fixed. Cleared when it happens again.
	fixed_at INTEGER
);
CREATE INDEX problems_last ON problems(last_at);
