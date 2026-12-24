-- A single-use invite is deleted when someone joins with it.
ALTER TABLE invites ADD COLUMN single_use INTEGER NOT NULL DEFAULT 1;
-- Links shared before this worked for everyone who had them, so they keep doing so.
UPDATE invites SET single_use = 0;
