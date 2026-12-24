-- Two roles, as a customer sets them up: one that can only read, and one for changes.
CREATE ROLE airlock_read LOGIN PASSWORD 'testbed-read';
CREATE ROLE airlock_write LOGIN PASSWORD 'testbed-write';

CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL, email text NOT NULL);
CREATE TABLE orders (
	id integer PRIMARY KEY,
	customer_id integer NOT NULL REFERENCES customers(id),
	status text NOT NULL,
	total numeric(10, 2) NOT NULL,
	paid_at timestamptz,
	details jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO customers SELECT n, 'Customer ' || n, 'customer' || n || '@example.com' FROM generate_series(1, 50) n;
-- 37 orders are stuck in 'pending'. 1,204 are 'archived', which is more than one change may touch.
INSERT INTO orders SELECT n, 1 + n % 50, CASE WHEN n <= 37 THEN 'pending' WHEN n <= 1241 THEN 'archived' ELSE 'paid' END,
	(n * 1.25)::numeric(10, 2), CASE WHEN n > 1241 THEN timestamptz '2026-12-01 10:00Z' + n * interval '1 minute' END,
	jsonb_build_object('source', 'web', 'n', n)
FROM generate_series(1, 1500) n;

-- Tables that changes must be refused on.
CREATE TABLE no_key (note text);
CREATE TABLE audited (id integer PRIMARY KEY, note text);
CREATE FUNCTION note_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER audited_change AFTER UPDATE ON audited FOR EACH ROW EXECUTE FUNCTION note_change();
CREATE TABLE folders (id integer PRIMARY KEY);
CREATE TABLE documents (id integer PRIMARY KEY, folder_id integer REFERENCES folders(id) ON DELETE CASCADE);
INSERT INTO no_key VALUES ('a');
INSERT INTO audited VALUES (1, 'a');
INSERT INTO folders VALUES (1);
INSERT INTO documents VALUES (1, 1);
-- A function that writes, which the reading role must not get anything out of.
CREATE FUNCTION sneaky_write() RETURNS integer LANGUAGE sql AS $$ UPDATE customers SET name = 'changed' WHERE id = 1 RETURNING id $$;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO airlock_read, airlock_write;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO airlock_write;
