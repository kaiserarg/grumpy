-- Where the link was sent, so that admins can tell open invites apart.
ALTER TABLE invites ADD COLUMN email TEXT;
