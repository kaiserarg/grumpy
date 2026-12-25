-- What a person said about requests: that ones like this are another kind of work.
CREATE TABLE route_corrections (
	id INTEGER PRIMARY KEY, kind TEXT NOT NULL,
	ask TEXT NOT NULL UNIQUE, -- the beginning of what was asked, to compare with and to show
	at TEXT NOT NULL
) STRICT;
-- The model a person wants for a kind of work, whenever it can take it.
CREATE TABLE route_picks (kind TEXT PRIMARY KEY, model TEXT NOT NULL) STRICT;
