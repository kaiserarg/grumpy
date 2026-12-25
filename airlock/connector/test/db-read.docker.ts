import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Output } from "../../src/gate/messages.ts";
import { withClient } from "../src/db/connect.ts";
import { checkReadingRole, readDatabase } from "../src/db/read.ts";
import { readSchema } from "../src/db/schema.ts";
import type { Context } from "../src/executor.ts";

const name = `t7_read_${process.pid}`;
const url = (user: string, password: string, database = name) =>
	`postgres://${user}:${password}@127.0.0.1:55432/${database}`;
const roles = ["reader", "writer", "owner", "column", "member", "files", "asleep"].map(
	(role) => `${name}_${role}`,
);
const as = (role: string) => url(`${name}_${role}`, "testbed");

async function admin(database: string, ...statements: string[]) {
	const client = new pg.Client(url("postgres", "testbed", database));
	await client.connect();
	try {
		let last: pg.QueryResult | undefined;
		for (const sql of statements) last = await client.query(sql);
		return last?.rows ?? [];
	} finally {
		await client.end();
	}
}

beforeAll(async () => {
	await admin(
		"postgres",
		`CREATE DATABASE ${name}`,
		...roles.map((role) => `CREATE ROLE ${role} LOGIN PASSWORD 'testbed'`),
	);
	await admin(
		name,
		`CREATE TYPE state AS ENUM ('pending', 'paid')`,
		`CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL)`,
		`CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES customers(id), state state,
			total numeric(30, 10), at timestamptz, details jsonb, raw bytea)`,
		`CREATE TABLE private (secret text DEFAULT 'planted')`,
		`INSERT INTO customers SELECT n, 'Customer ' || n FROM generate_series(1, 1000) n`,
		`INSERT INTO orders VALUES (1, 1, 'paid', 12345678901234567890.1234567891, '2026-12-01 10:00:00.123456Z', '{"a": 1.10}', '\\x00ff'),
			(2, 1, NULL, 'NaN', NULL, NULL, '')`,
		`CREATE FUNCTION sneaky_write() RETURNS integer LANGUAGE sql AS $$ UPDATE customers SET name = 'changed' WHERE id = 1 RETURNING id $$`,
		`CREATE FUNCTION sneaky_definer() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ UPDATE customers SET name = 'changed' WHERE id = 1 RETURNING id $$`,
		`CREATE SEQUENCE counter`,
		...roles.map((role) => `GRANT SELECT ON customers, orders TO ${role}`),
		`GRANT USAGE ON SEQUENCE counter TO ${name}_reader`,
		`GRANT DELETE ON orders TO ${name}_writer`,
		`GRANT UPDATE (name) ON customers TO ${name}_column`,
		`GRANT ${name}_writer TO ${name}_member WITH INHERIT FALSE, SET TRUE`,
		`GRANT pg_read_server_files TO ${name}_files`,
		`CREATE TABLE theirs (id integer)`,
		`ALTER TABLE theirs OWNER TO ${name}_owner`,
	);
});

afterAll(async () => {
	await admin(
		"postgres",
		`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
		...roles.map((role) => `DROP ROLE IF EXISTS ${role}`),
	);
});

const context = (role = "reader", signal = new AbortController().signal) =>
	({
		operationId: "op",
		settings: { databases: { shop: { readUrl: as(role), writeUrl: "" } } },
		signal,
	}) as unknown as Context;
const read = (sql: string, role?: string, signal?: AbortSignal) =>
	readDatabase({ kind: "database.read", database: "shop", sql }, context(role, signal)) as Promise<
		Extract<Output, { type: "rows" }>
	>;
const nameOfFirst = async () =>
	(await admin(name, "SELECT name FROM customers WHERE id = 1"))[0]?.name;
const running = async () =>
	(
		await admin(
			"postgres",
			`SELECT pid FROM pg_stat_activity WHERE datname = '${name}' AND state <> 'idle' AND pid <> pg_backend_pid()`,
		)
	).length;

test("gives every value as the text the database wrote", async () => {
	const output = await read("SELECT id, total, at, details, raw, state FROM orders ORDER BY id;");
	expect(output).toEqual({
		type: "rows",
		columns: ["id", "total", "at", "details", "raw", "state"],
		rows: [
			[
				"1",
				"12345678901234567890.1234567891",
				"2026-12-01 10:00:00.123456+00",
				'{"a": 1.10}',
				"\\x00ff",
				"paid",
			],
			["2", "NaN", null, null, "\\x", null],
		],
		truncated: false,
		hidden: 0,
	});
});

test("keeps the column names when there are no rows, and columns with the same name apart", async () => {
	expect(await read("SELECT 1 AS a, 2 AS a WHERE false")).toMatchObject({
		columns: ["a", "a"],
		rows: [],
		truncated: false,
	});
	expect((await read("SELECT 1 AS a, 2 AS a")).rows).toEqual([["1", "2"]]);
});

test("20. the reading role can't write, even through a function that writes", async () => {
	for (const sql of [
		"UPDATE customers SET name = 'changed'",
		"WITH w AS (UPDATE customers SET name = 'changed' RETURNING id) SELECT * FROM w",
		"SELECT sneaky_write()",
		"SELECT sneaky_definer()",
		"SELECT set_config('transaction_read_only', 'off', false), sneaky_definer()",
		"SELECT nextval('counter')",
		"SELECT lo_create(0)",
		"SELECT * INTO copied FROM customers",
		"SELECT 1; DELETE FROM customers",
		"SELECT 1; COMMIT; SELECT sneaky_definer()",
		"COPY customers TO PROGRAM 'cat'",
		"DO $$ BEGIN PERFORM sneaky_definer(); END $$",
		"SELECT pg_read_file('/etc/passwd')",
		"SELECT * FROM private",
	])
		await expect(read(sql), sql).rejects.toThrow(/^The database said: /);
	expect(await nameOfFirst()).toBe("Customer 1");
});

test("tells an agent where its query is wrong", async () => {
	await expect(read("SELECT nme FROM customers")).rejects.toThrow(
		'"nme" does not exist (at character 8)',
	);
	await expect(read("EXPLAIN SELECT 1")).rejects.toThrow("Only one SELECT");
});

test("a session's settings and locks are gone before the next read", async () => {
	await read("SELECT pg_advisory_lock(7), set_config('search_path', 'nowhere', false)");
	expect((await read("SELECT count(*) FROM customers")).rows).toEqual([["1000"]]);
	expect(
		await admin(name, "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 7"),
	).toEqual([]);
});

test("stops at 500 rows", async () => {
	const output = await read("SELECT id FROM customers ORDER BY id");
	expect(output.rows).toHaveLength(500);
	expect(output.rows[499]).toEqual(["500"]);
	expect(output.truncated).toBe(true);
	const exact = await read("SELECT id FROM customers LIMIT 500");
	expect([exact.rows.length, exact.truncated]).toEqual([500, false]);
});

test("stops at 256 KB, and hangs up on a flood", async () => {
	const output = await read("SELECT repeat('é', 50000) FROM customers");
	expect(output.rows).toHaveLength(2);
	expect(output.truncated).toBe(true);
	const flood = await read(
		"SELECT repeat('x', CASE id WHEN 1 THEN 1 ELSE 20000000 END) FROM customers",
	);
	expect([flood.rows, flood.truncated]).toEqual([[["x"]], true]);
	await expect(read("SELECT repeat('x', 20000000)")).rejects.toThrow("larger than 256 KB");
	await expect.poll(running).toBe(0);
});

test("21. a 60-second query stops at the 10-second limit, in the database too", async () => {
	for (const sql of [
		"SELECT pg_sleep(60)",
		// Turns off the database's own limit. Ours holds.
		"SELECT set_config('statement_timeout', '0', false), pg_sleep(n) FROM generate_series(1, 60) n",
	]) {
		const start = performance.now();
		await expect(read(sql)).rejects.toThrow(/Stopped after 10 seconds|statement timeout/);
		const took = performance.now() - start;
		expect(took).toBeGreaterThan(9000);
		expect(took).toBeLessThan(14_000);
		await expect.poll(running).toBe(0);
	}
});

test("stops at once when the operation is called off", async () => {
	const stop = new AbortController();
	const reading = read("SELECT pg_sleep(60)", "reader", stop.signal);
	setTimeout(() => stop.abort(), 1500);
	await expect(reading).rejects.toThrow("Stopped before it finished");
	await expect.poll(running).toBe(0);
	await expect(read("SELECT 1", "reader", stop.signal)).rejects.toThrow("Stopped");
});

test("refuses a reading role that can do more than read", async () => {
	expect(await checkReadingRole(as("reader"))).toEqual([]);
	const database = await checkReadingRole(url("postgres", "testbed"));
	expect(database).toContain("is a superuser");
	for (const [role, problem] of [
		["writer", "can change public.orders"],
		["column", "can change public.customers"],
		["member", "can change public.orders"],
		["owner", "owns public.theirs"],
		["files", "is a member of pg_read_server_files"],
	] as const) {
		expect(await checkReadingRole(as(role)), role).toContain(problem);
		await expect(read("SELECT 1", role), role).rejects.toThrow("can do more than read");
	}
});

test("refuses while the role can use an extension that opens other connections", async () => {
	await admin(name, "CREATE EXTENSION dblink");
	try {
		await expect(read("SELECT 1")).rejects.toThrow(/can run dblink\w*, which reaches outside/);
		// What the README says to do when something else needs it.
		await admin(name, "REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC");
		expect((await read("SELECT 1")).rows).toEqual([["1"]]);
	} finally {
		await admin(name, "DROP EXTENSION dblink");
	}
	expect((await read("SELECT 1")).rows).toEqual([["1"]]);
});

test("the schema lists only what the role may read, and no default values", async () => {
	const output = await readSchema({ kind: "database.schema", database: "shop" }, context());
	if (output.type !== "text") throw new Error("Not text");
	expect(output.text).toContain("public.orders (table");
	expect(output.text).toContain("  id: integer, primary key");
	expect(output.text).toContain("  customer_id: integer, not null, refers to public.customers(id)");
	expect(output.text).toContain("  state: public.state, one of 'pending', 'paid'");
	expect(output.text).not.toMatch(/private|planted|theirs/);
});

test("says what is wrong without naming the server's address", async () => {
	const settings = {
		databases: { shop: { readUrl: "postgres://a:b@127.0.0.1:1/x", writeUrl: "" } },
	};
	const failing = readDatabase({ kind: "database.read", database: "shop", sql: "SELECT 1" }, {
		...context(),
		settings,
	} as unknown as Context);
	await expect(failing).rejects.toThrow("Couldn't connect to the database (ECONNREFUSED)");
	await expect(
		readDatabase({ kind: "database.read", database: "toString", sql: "SELECT 1" }, context()),
	).rejects.toThrow("no database called toString. It has: shop");
	await expect(withClient(as("reader"), { seconds: 1 }, async () => "fine")).resolves.toBe("fine");
});

test("the roles that the README tells people to make can read, and only read", async () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	const sql = readme.match(/```sql\n([\s\S]*?)```/)?.[1] as string;
	const [reader, writer] = [`${name}_made_read`, `${name}_made_write`];
	try {
		await admin(name, sql.replaceAll("airlock_read", reader).replaceAll("airlock_write", writer));
		expect(await checkReadingRole(url(reader, "CHOOSE-ONE"))).toEqual([]);
		expect(await checkReadingRole(url(writer, "CHOOSE-ANOTHER"))).toContain(
			"can change public.customers",
		);
	} finally {
		await admin(name, `DROP OWNED BY ${reader}, ${writer}`, `DROP ROLE ${reader}, ${writer}`);
	}
});
