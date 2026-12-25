import { connect, createServer, type Server } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { Plan, Preview } from "../../src/gate/messages.ts";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { OutcomeUnknown } from "../src/db/safety.ts";
import { type Context, type Draft, Refusal } from "../src/executor.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

const HOST = "127.0.0.1:55432";
const NAME = `db_change_${process.pid}`;
const root = (database: string) => `postgres://postgres:testbed@${HOST}/${database}`;
const readUrl = `postgres://airlock_read:testbed-read@${HOST}/${NAME}`;
const writeUrl = `postgres://airlock_write:testbed-write@${HOST}/${NAME}`;
const runner = runnerFor(executors);
let admin: pg.Client;

const SCHEMA = `
	CREATE SCHEMA app;
	CREATE TYPE app.mood AS ENUM ('sad', 'happy');
	CREATE DOMAIN app.short AS varchar(3);
	CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL);
	INSERT INTO customers SELECT n, 'Customer ' || n FROM generate_series(1, 5) n;
	CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES customers(id),
		status text NOT NULL, total numeric(10, 2) NOT NULL CHECK (total >= 0), paid_at timestamptz, "odd "" name" text);
	INSERT INTO orders SELECT n, 1 + n % 5, CASE WHEN n <= 37 THEN 'pending' WHEN n <= 1241 THEN 'archived' ELSE 'paid' END,
		n * 1.25, timestamptz '2026-12-01 10:00:00.123456Z' + n * interval '1 microsecond', 'x' FROM generate_series(1, 1300) n;
	CREATE TABLE "every ""type" (a text, b integer, n numeric, n2 numeric(10, 2), f float8, f4 real, at timestamptz, local timestamp,
		day date, span interval, doc jsonb, raw json, bytes bytea, tags text[], grid integer[][], mood app.mood, moods app.mood[],
		short app.short, fixed char(5), bits bit(3), ip inet, id uuid, yes boolean, cash money, r int4range, big bigint, "char" "char",
		x xml, note text, PRIMARY KEY (b, a));
	INSERT INTO "every ""type" VALUES
		('a', 1, 'NaN', 1.10, 'NaN', 0.1, '2026-12-01 10:00:00.123456+05', '0044-03-15 12:00:00.000001 BC', 'infinity', '1 year -2 days 03:04:05.678901',
			'{"b": 1.10, "a": 12345678901234567890.123}', '{"b":  1, "b": 2}', '\\x00ff5c27', ARRAY['a,b', 'NULL', NULL, '', '"', '\\'], '{{1,2},{3,4}}',
			'happy', '{sad,happy}', 'abc', 'ab', B'101', '10.0.0.1/8', '00000000-0000-4000-8000-000000000001', true, 12.34, '[1,5)', 9223372036854775807, 'x',
			'<a>1</a>', ''),
		('b', 1, 123456789012345678901234567890.1234567890, -0.01, '-0', 1e-40, '-infinity', NULL, '2024-02-29', NULL, 'null', 'null', '', '{}', NULL,
			NULL, '{}', '', '', NULL, '::1', NULL, false, NULL, 'empty', -9223372036854775808, NULL, NULL, NULL),
		('ü 🙂', 0, 1.000, NULL, 0.1, NULL, NULL, 'infinity', NULL, '-00:00:00.000001', '"\\u00e9\\n"', '[]', NULL, '[2:3]={x,y}', '{}',
			'sad', NULL, NULL, NULL, B'000', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '', E'line\\nbreak\\t''"\\\\');
	CREATE TABLE numbered (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), state text DEFAULT 'new', name varchar(5) UNIQUE);
	CREATE TABLE notes (id integer PRIMARY KEY, numbered_id bigint REFERENCES numbered(id));

	CREATE TABLE no_key (note text);
	CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
	CREATE FUNCTION risky() RETURNS integer LANGUAGE sql VOLATILE AS 'UPDATE public.customers SET name = ''changed'' RETURNING id';
	CREATE FUNCTION risky_check(integer) RETURNS boolean LANGUAGE sql VOLATILE AS 'SELECT true';
	CREATE TABLE with_trigger (id integer PRIMARY KEY, note text);
	CREATE TRIGGER t AFTER UPDATE ON with_trigger FOR EACH ROW EXECUTE FUNCTION touch();
	CREATE TABLE with_rule (id integer PRIMARY KEY, note text);
	CREATE RULE r AS ON DELETE TO with_rule DO ALSO DELETE FROM customers;
	CREATE TABLE cascades (id integer PRIMARY KEY, note text);
	CREATE TABLE c1 (id integer REFERENCES cascades ON DELETE CASCADE);
	CREATE TABLE sets_null (id integer PRIMARY KEY, note text);
	CREATE TABLE c2 (id integer REFERENCES sets_null ON DELETE SET NULL);
	CREATE TABLE updates (id integer PRIMARY KEY, note text);
	CREATE TABLE c3 (id integer REFERENCES updates ON UPDATE CASCADE);
	CREATE TABLE secured (id integer PRIMARY KEY, note text);
	ALTER TABLE secured ENABLE ROW LEVEL SECURITY;
	CREATE TABLE parted (id integer PRIMARY KEY, note text) PARTITION BY RANGE (id);
	CREATE TABLE part PARTITION OF parted FOR VALUES FROM (0) TO (10);
	CREATE TABLE parent (id integer PRIMARY KEY, note text);
	CREATE TABLE child (PRIMARY KEY (id)) INHERITS (parent);
	CREATE TABLE generated (id integer PRIMARY KEY, note text, twice integer GENERATED ALWAYS AS (id * 2) STORED);
	CREATE TABLE always (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text);
	CREATE TABLE checked (id integer PRIMARY KEY CHECK (risky_check(id)), note text);
	CREATE TABLE risky_default (id integer PRIMARY KEY, note text DEFAULT risky()::text);
	CREATE TABLE locked_away (id integer PRIMARY KEY, note text);
	CREATE VIEW seen AS SELECT * FROM customers;
	GRANT USAGE ON SCHEMA app TO airlock_write;
	GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO airlock_write;
	GRANT USAGE ON SCHEMA app TO airlock_read;
	GRANT SELECT ON ALL TABLES IN SCHEMA public TO airlock_read;
	GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO airlock_write;
	REVOKE ALL ON locked_away FROM airlock_write;`;

async function asRoot<T>(database: string, work: (client: pg.Client) => Promise<T>) {
	const client = new pg.Client(root(database));
	await client.connect();
	try {
		return await work(client);
	} finally {
		await client.end();
	}
}

beforeAll(async () => {
	await asRoot("postgres", (client) => client.query(`CREATE DATABASE ${NAME}`));
	admin = new pg.Client(root(NAME));
	await admin.connect();
});
beforeEach(async () => {
	await admin.query(
		"DROP SCHEMA public CASCADE; DROP SCHEMA IF EXISTS app CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO PUBLIC",
	);
	await admin.query(SCHEMA);
});
afterAll(async () => {
	await admin?.end();
	await asRoot("postgres", (client) =>
		client.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`),
	);
});

let made = 0;
async function setup(url = writeUrl): Promise<Context> {
	const { context } = await testContext(`op${++made}`);
	context.settings.databases.shop = { readUrl, writeUrl: url };
	return context;
}
const parse = (input: OperationInput) => operationSchema.parse(input);
/** The fields that the connector's core adds, as far as an executor looks at them. */
const planFrom = (draft: Draft, context: Context, input: OperationInput) =>
	({ ...draft, operationId: context.operationId, operation: parse(input) }) as Plan;
const plan = async (input: OperationInput, context: Context) =>
	planFrom(await runner.plan(parse(input), context), context, input);
const run = (input: OperationInput, planned: Plan, context: Context) =>
	runner.run(parse(input), planned, context);
const rowsIn = (draft: { preview: Preview }) => {
	if (draft.preview.type !== "rows") throw new Error("Not rows");
	return draft.preview;
};
/** Everything in a table, as the database writes it. */
const dump = async (table: string) =>
	(await admin.query(`SELECT t::text AS row FROM ${table} t ORDER BY 1`)).rows.map((r) => r.row);
const undoOf = (context: Context): [OperationInput, Context] => [
	{ kind: "undo", operationId: context.operationId },
	{ ...context, operationId: `undo-${context.operationId}` },
];
async function undo(context: Context) {
	const [input, next] = undoOf(context);
	const planned = await plan(input, next);
	await run(input, planned, next);
	return planned;
}
const refusal = async (work: Promise<unknown>) => {
	const error = await work.then(
		() => null,
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(Refusal);
	return (error as Refusal).message;
};

const table = (name: string) => ({ name });
const fix: OperationInput = {
	kind: "database.update",
	database: "shop",
	table: table("orders"),
	where: [{ column: "status", is: "=", value: "pending" }],
	set: { status: "paid", total: "9.999" },
};
const remove: OperationInput = {
	kind: "database.delete",
	database: "shop",
	table: table("orders"),
	where: [{ column: "status", is: "=", value: "pending" }],
};

test("16: a preview of 37 rows changes nothing, the change touches exactly 37, and undo restores them", async () => {
	const context = await setup();
	const start = await dump("orders");
	const planned = await plan(fix, context);
	expect(await dump("orders")).toEqual(start);
	expect(planned).toMatchObject({ summary: "Change 37 rows in shop/public.orders", rows: 37 });
	const preview = rowsIn(planned);
	expect(preview).toMatchObject({ key: ["id"], more: 0 });
	expect(preview.changes.map((change) => change.before![0])).toEqual(
		Array.from({ length: 37 }, (_, n) => String(n + 1)),
	);
	expect(preview.changes[0]!.before!.slice(2, 4)).toEqual(["pending", "1.25"]);
	// As the database rounds it, not as it was asked.
	expect(preview.changes[0]!.after!.slice(2, 4)).toEqual(["paid", "10.00"]);

	await run(fix, planned, context);
	const end = await dump("orders");
	expect(end.filter((row) => !start.includes(row))).toHaveLength(37);
	const back = await undo(context);
	expect(back).toMatchObject({
		rows: 37,
		before: planned.after,
		after: planned.before,
		undoable: false,
	});
	expect(await dump("orders")).toEqual(start);
	expect(await refusal(undo(context))).toMatch(/37 of 37 rows changed since/);
});

test("16: deleted rows come back exactly, once", async () => {
	const context = await setup();
	const start = await dump("orders");
	const planned = await plan(remove, context);
	expect(await dump("orders")).toEqual(start);
	expect(planned).toMatchObject({ rows: 37, after: null });
	await run(remove, planned, context);
	expect(await dump("orders")).toHaveLength(start.length - 37);
	await undo(context);
	expect(await dump("orders")).toEqual(start);
	expect(await refusal(undo(context))).toMatch(/Nothing was put back/);
});

test("17: a row added between preview and approval stops the change", async () => {
	for (const operation of [fix, remove]) {
		const context = await setup();
		const planned = await plan(operation, context);
		const id = operation === fix ? 5001 : 5002;
		await admin.query(`INSERT INTO orders VALUES (${id}, 1, 'pending', 1, null, null)`);
		const start = await dump("orders");
		expect(await refusal(run(operation, planned, context))).toMatch(
			/rows match now, but the preview/,
		);
		expect(await dump("orders")).toEqual(start);
		expect(await context.restorePoints.load(context.operationId)).toBeNull();
	}
});

test("a changed value stops the change, also in a row past the preview and with the same count", async () => {
	const context = await setup();
	const operation = { ...fix, where: [{ column: "id", is: "<=", value: 200 }] } as OperationInput;
	const planned = await plan(operation, context);
	expect(rowsIn(planned).changes).toHaveLength(50);
	expect(rowsIn(planned).more).toBe(150);
	await admin.query("UPDATE orders SET total = total + 0.01 WHERE id = 199");
	expect(await refusal(run(operation, planned, context))).toMatch(
		/no longer what the preview showed/,
	);
});

test("18: undo restores nothing when 2 of the 37 were edited, and lists them", async () => {
	const context = await setup();
	await run(fix, await plan(fix, context), context);
	await admin.query("UPDATE orders SET paid_at = paid_at + interval '1 microsecond' WHERE id = 7");
	await admin.query("DELETE FROM orders WHERE id = 12");
	const start = await dump("orders");
	const message = await refusal(undo(context));
	expect(message).toBe("2 of 37 rows changed since: id 7; id 12. Nothing was put back.");
	expect(await dump("orders")).toEqual(start);
});

test("18: an edit between the undo's preview and its approval stops it too", async () => {
	const context = await setup();
	await run(remove, await plan(remove, context), context);
	const [input, next] = undoOf(context);
	const planned = await plan(input, next);
	await admin.query("INSERT INTO orders VALUES (3, 1, 'new', 1, null, null)");
	const start = await dump("orders");
	expect(await refusal(run(input, planned, next))).toMatch(/1 of 37 rows changed since: id 3/);
	expect(await dump("orders")).toEqual(start);
});

test("19: tables where a change can do more than it shows are refused, with the reason", async () => {
	const reasons: Record<string, RegExp> = {
		no_key: /no primary key/,
		with_trigger: /trigger/,
		with_rule: /rule/,
		cascades: /rows in public\.c1, through a foreign key/,
		sets_null: /rows in public\.c2/,
		updates: /rows in public\.c3/,
		secured: /row security/,
		parted: /partitioned/,
		part: /partitioned/,
		parent: /inherits/,
		child: /inherits/,
		generated: /works out twice by itself/,
		always: /always numbers id/,
		checked: /checks calls a function/,
		seen: /a view/,
		missing: /no such table/,
		locked_away: /doesn't allow this/,
	};
	const context = await setup();
	for (const [name, reason] of Object.entries(reasons)) {
		const where = [{ column: "id", is: "=" as const, value: 1 }];
		const base = { database: "shop", table: table(name) };
		for (const operation of [
			{ kind: "database.update", ...base, where, set: { note: "x" } },
			{ kind: "database.delete", ...base, where },
			{ kind: "database.insert", ...base, rows: [{ note: "x" }] },
		] satisfies OperationInput[]) {
			expect(await refusal(plan(operation, context)), `${operation.kind} ${name}`).toMatch(reason);
		}
	}
	const catalog = {
		...remove,
		table: { schema: "pg_catalog", name: "pg_class" },
	} as OperationInput;
	expect(await refusal(plan(catalog, context))).toMatch(/own tables/);
});

test("19: a trigger or a new column that arrives after the preview stops the change", async () => {
	const context = await setup();
	const planned = await plan(fix, context);
	await admin.query("ALTER TABLE orders ADD COLUMN extra text");
	expect(await refusal(run(fix, planned, context))).toMatch(/no longer what the preview showed/);

	// The trigger is added by somebody whose transaction is still open when the change starts.
	const again = await plan(fix, context);
	await admin.query(
		"BEGIN; CREATE TRIGGER t AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch()",
	);
	const running = refusal(run(fix, again, context));
	await new Promise((resolve) => setTimeout(resolve, 1000));
	await admin.query("COMMIT");
	expect(await running).toMatch(/trigger/);
});

test("more than 1,000 rows are refused, and 1,000 are not", async () => {
	const context = await setup();
	const all = {
		...remove,
		where: [{ column: "status", is: "=", value: "archived" }],
	} as OperationInput;
	expect(await refusal(plan(all, context))).toMatch(/1,204 rows match.*at most 1,000 rows/);
	const most = { ...fix, where: [{ column: "id", is: "<=", value: 1000 }] } as OperationInput;
	const start = await dump("orders");
	await run(most, await plan(most, context), context);
	await undo(context);
	expect(await dump("orders")).toEqual(start);
});

test("every kind of value survives an update, a delete and their undo", async () => {
	const name = 'every "type';
	const sql = '"every ""type"';
	const start = await dump(sql);
	const where = [{ column: "b", is: "in" as const, value: [0, 1] }];
	const wipe = Object.fromEntries(
		"n n2 f f4 at local day span doc raw bytes tags grid mood moods short fixed bits ip id yes cash r big char x note"
			.split(" ")
			.map((column) => [column, null]),
	);
	const updating = await setup();
	const update: OperationInput = {
		kind: "database.update",
		database: "shop",
		table: table(name),
		where,
		set: wipe,
	};
	const planned = await plan(update, updating);
	const { columns, key, changes } = rowsIn(planned);
	expect(key).toEqual(["b", "a"]);
	expect(changes.map((change) => change.before![0])).toEqual(["ü 🙂", "a", "b"]);
	const cell = (row: number, column: string) => changes[row]!.before![columns.indexOf(column)];
	expect(cell(1, "note")).toBe("");
	expect(cell(2, "note")).toBeNull();
	expect(cell(1, "at")).toBe("2026-12-01 05:00:00.123456+00");
	expect(cell(2, "n")).toBe("123456789012345678901234567890.1234567890");
	await run(update, planned, updating);
	expect(await dump(sql)).not.toEqual(start);
	await undo(updating);
	expect(await dump(sql)).toEqual(start);

	const deleting = await setup();
	const all: OperationInput = {
		kind: "database.delete",
		database: "shop",
		table: table(name),
		where,
	};
	await run(all, await plan(all, deleting), deleting);
	expect(await dump(sql)).toEqual([]);
	await undo(deleting);
	expect(await dump(sql)).toEqual(start);
});

test("values and names are never SQL", async () => {
	const context = await setup();
	const start = await dump("customers");
	const evil = `x'; DROP TABLE customers; --"`;
	const operation = {
		...fix,
		where: [{ column: "id", is: "=", value: 1 }],
		set: { 'odd " name': evil },
	} as OperationInput;
	await run(operation, await plan(operation, context), context);
	const { rows } = await admin.query('SELECT "odd "" name" AS odd FROM orders WHERE id = 1');
	expect(rows).toEqual([{ odd: evil }]);
	expect(await dump("customers")).toEqual(start);
	for (const column of [evil, 'id" = 1 OR "id', "ctid", "ID", "__proto__"]) {
		const where = [{ column, is: "=" as const, value: "1" }];
		expect(await refusal(plan({ ...remove, where } as OperationInput, context))).toMatch(
			/no column/,
		);
	}
	expect(
		await refusal(
			plan({ ...remove, table: table('orders" WHERE true; --') } as OperationInput, context),
		),
	).toMatch(/no such table/);
	// 63 characters but more bytes, which Postgres would cut down to another table's name.
	await admin.query(`CREATE TABLE "${"é".repeat(31)}" (id integer PRIMARY KEY)`);
	expect(
		await refusal(plan({ ...remove, table: table("é".repeat(32)) } as OperationInput, context)),
	).toMatch(/no such table/);
});

test("an operator of the same name in public isn't used", async () => {
	await admin.query(`CREATE FUNCTION public.always_true(text, text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
		CREATE OPERATOR public.= (LEFTARG = text, RIGHTARG = text, FUNCTION = public.always_true);
		ALTER ROLE airlock_write IN DATABASE ${NAME} SET search_path = public, pg_catalog`);
	try {
		expect((await plan(remove, await setup())).rows).toBe(37);
	} finally {
		await admin.query(`ALTER ROLE airlock_write IN DATABASE ${NAME} RESET search_path`);
	}
});

test("conditions mean what they say, and unclear ones are refused", async () => {
	const context = await setup();
	const counted = async (...where: unknown[]) =>
		(await plan({ ...remove, where } as OperationInput, context)).rows;
	expect(await counted({ column: "id", is: "in", value: [1, "2", 9999] })).toBe(2);
	expect(
		await counted({ column: "id", is: ">", value: 10 }, { column: "id", is: "<=", value: 12 }),
	).toBe(2);
	expect(
		await counted(
			{ column: "status", is: "!=", value: "archived" },
			{ column: "paid_at", is: "not null" },
		),
	).toBe(96);
	const refused = (where: unknown) => refusal(counted(where));
	expect(await refused({ column: "paid_at", is: "null" })).toMatch(/No rows/);
	expect(await refused({ column: "id", is: "=", value: null })).toMatch(/Use "null"/);
	expect(await refused({ column: "id", is: "=" })).toMatch(/needs a value/);
	expect(await refused({ column: "id", is: "=", value: [1] })).toMatch(/single value/);
	expect(await refused({ column: "id", is: "in", value: 1 })).toMatch(/needs a list/);
	expect(await refused({ column: "id", is: "null", value: 1 })).toMatch(/takes no value/);
	expect(await refused({ column: "id", is: "=", value: "one" })).toMatch(/invalid input syntax/);
});

test("what the table itself forbids shows in the preview", async () => {
	const context = await setup();
	const set = (values: object) => refusal(plan({ ...fix, set: values } as OperationInput, context));
	expect(await set({ id: 5 })).toMatch(/primary key/);
	expect(await set({ total: -1 })).toMatch(/check constraint/);
	expect(await set({ status: null })).toMatch(/not-null/);
	expect(await set({ customer_id: 99 })).toMatch(/foreign key/);
	expect(await set({ nothing: 1 })).toMatch(/no column/);
	const customers = {
		...remove,
		table: table("customers"),
		where: [{ column: "id", is: "=", value: 1 }],
	} as OperationInput;
	expect(await refusal(plan(customers, context))).toMatch(/foreign key constraint.*orders/);
	expect(await refusal(plan({ ...fix, database: "other" } as OperationInput, context))).toMatch(
		/no database/,
	);
});

const add: OperationInput = {
	kind: "database.insert",
	database: "shop",
	table: table("numbered"),
	rows: [{ name: "one" }, { name: "two", state: null, at: "2026-01-01T00:00:00.000001Z" }],
};

test("insert shows what the database fills in, and undo takes out exactly those rows", async () => {
	const context = await setup();
	await admin.query("INSERT INTO numbered (name) VALUES ('zero')");
	const start = await dump("numbered");
	const planned = await plan(add, context);
	expect(await dump("numbered")).toEqual(start);
	const automatic = "(filled in by the database)";
	expect(rowsIn(planned).changes).toEqual([
		{ before: null, after: [automatic, automatic, "new", "one"] },
		{ before: null, after: [automatic, "2026-01-01 00:00:00.000001+00", null, "two"] },
	]);
	await run(add, planned, context);
	expect(await dump("numbered")).toHaveLength(3);
	await undo(context);
	expect(await dump("numbered")).toEqual(start);
	expect(await refusal(undo(context))).toMatch(/2 of 2 rows changed since/);
});

test("undo of an insert keeps rows that were edited or are used by others", async () => {
	const context = await setup();
	await run(add, await plan(add, context), context);
	await admin.query("INSERT INTO notes SELECT 1, id FROM numbered WHERE name = 'one'");
	expect(await refusal(undo(context))).toMatch(/foreign key/);
	await admin.query("DELETE FROM notes; UPDATE numbered SET state = 'used' WHERE name = 'one'");
	expect(await refusal(undo(context))).toMatch(/1 of 2 rows changed since/);
	expect(await dump("numbered")).toHaveLength(2);
});

test("insert refuses what doesn't fit, a changed default, and defaults that could do more", async () => {
	const context = await setup();
	const rows = (...values: object[]) => ({ ...add, rows: values }) as OperationInput;
	// A cast to varchar(5) would have cut this off without a word.
	expect(await refusal(plan(rows({ name: "too long" }), context))).toMatch(/too long/);
	expect(await refusal(plan(rows({ name: "a" }, { name: "a" }), context))).toMatch(/unique/);
	const risky = { ...rows({ id: 1 }), table: table("risky_default") } as OperationInput;
	const start = await dump("customers");
	expect(await refusal(plan(risky, context))).toMatch(/Give it a value/);
	expect(await dump("customers")).toEqual(start);
	const planned = await plan(add, context);
	await admin.query("ALTER TABLE numbered ALTER state SET DEFAULT 'other'");
	expect(await refusal(run(add, planned, context))).toMatch(/differ from the preview/);
	expect(await dump("numbered")).toEqual([]);
});

test("nothing changes when the restore point can't be saved, and it is saved before the commit", async () => {
	for (const operation of [fix, remove, add]) {
		const context = await setup();
		const planned = await plan(operation, context);
		const start = [await dump("orders"), await dump("numbered")];
		let seen: unknown;
		const full: Context = {
			...context,
			restorePoints: {
				...context.restorePoints,
				save: async () => {
					seen = [await dump("orders"), await dump("numbered")];
					throw new Error("No space left on device");
				},
			},
		};
		await expect(run(operation, planned, full)).rejects.toThrow("No space left");
		expect(seen).toEqual(start);
		expect([await dump("orders"), await dump("numbered")]).toEqual(start);
	}
});

test("a row somebody else is changing is waited for, then refused", async () => {
	const context = await setup();
	const planned = await plan(fix, context);
	await admin.query("BEGIN; UPDATE orders SET total = 5 WHERE id = 1");
	const running = refusal(run(fix, planned, context));
	await new Promise((resolve) => setTimeout(resolve, 1000));
	await admin.query("COMMIT");
	expect(await running).toMatch(/Nothing was changed/);
	expect((await admin.query("SELECT FROM orders WHERE status = 'pending'")).rowCount).toBe(37);
});

test("a change that runs out of time leaves nothing behind", async () => {
	const context = await setup();
	const planned = await plan(fix, context);
	const start = await dump("orders");
	const stop = new AbortController();
	const slow: Context = {
		...context,
		signal: stop.signal,
		restorePoints: { ...context.restorePoints, save: async () => stop.abort() },
	};
	await expect(run(fix, planned, slow)).rejects.toThrow("Nothing was changed");
	expect(await dump("orders")).toEqual(start);
});

/** Passes everything on, except the answer to COMMIT: then the line goes dead. */
async function lossyLine(): Promise<{ url: string; server: Server; commits: () => number }> {
	let commits = 0;
	const server = createServer((client) => {
		const upstream = connect(55432, "127.0.0.1");
		let dead = false;
		client.on("error", () => {});
		upstream.on("error", () => {});
		client.on("data", (data) => {
			upstream.write(data);
			if (!data.includes("COMMIT")) return;
			commits++;
			dead = true;
			setTimeout(() => client.destroy(), 300);
		});
		upstream.on("data", (data) => !dead && client.write(data));
		client.on("close", () => upstream.end());
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	return { url: writeUrl.replace(HOST, `127.0.0.1:${port}`), server, commits: () => commits };
}

test("a commit whose answer was lost is reported as unknown, not tried again, and can still be undone", async () => {
	const line = await lossyLine();
	try {
		const context = await setup(line.url);
		const start = await dump("orders");
		const planned = await plan(fix, context);
		const error = await run(fix, planned, context).catch((error: unknown) => error);
		expect(error).toBeInstanceOf(OutcomeUnknown);
		expect((error as Error).message).toMatch(/may or may not have happened/);
		expect(line.commits()).toBe(1);
		// Here it did happen, and the restore point was already on disk.
		expect((await admin.query("SELECT FROM orders WHERE status = 'pending'")).rowCount).toBe(0);
		context.settings.databases.shop!.writeUrl = writeUrl;
		await undo(context);
		expect(await dump("orders")).toEqual(start);
	} finally {
		line.server.close();
	}
});

test("a database that can't be reached is not described in the error", async () => {
	const context = await setup("postgres://airlock_write:hidden-word@127.0.0.1:1/shop");
	const error = await plan(fix, context).catch((error: Error) => error);
	expect((error as Error).message).toBe("The database can't be reached. Nothing was changed.");
	const wrong = await setup(writeUrl.replace("testbed-write", "wrong"));
	const denied = await plan(fix, wrong).catch((error: Error) => error);
	expect((denied as Error).message).toMatch(/did not accept the connection/);
	expect((denied as Error).message).not.toMatch(/airlock_write|wrong/);
});

test("long values are cut in the preview, and still show that they differ", async () => {
	const context = await setup();
	const long = "a".repeat(5000);
	await admin.query("UPDATE customers SET name = $1 WHERE id = 1", [`${long}b`]);
	const operation = {
		...fix,
		table: table("customers"),
		where: [{ column: "id", is: "=", value: 1 }],
		set: { name: `${long}c` },
	} as OperationInput;
	const { before, after } = rowsIn(await plan(operation, context)).changes[0]!;
	expect(before![1]).toMatch(/^a{500}… \(5,001 characters, fingerprint [0-9a-f]{8}\)$/);
	expect(after![1]).not.toBe(before![1]);
});

test("a secret that the preview cuts in half is hidden, and its stand-in is never written", async () => {
	const context = await setup();
	const secret = ["postgres://app:", "planted".repeat(8), "@db/shop"].join("");
	const long = `${"a ".repeat(230)}${secret}${" b".repeat(200)}`;
	await admin.query("UPDATE customers SET name = $1 WHERE id = 1", [long]);
	const customer = {
		database: "shop",
		table: table("customers"),
		where: [{ column: "id", is: "=" as const, value: 1 }],
	};
	const planned = await plan({ kind: "database.delete", ...customer }, context).catch(String);
	expect(planned).toMatch(/foreign key/);
	await admin.query("DELETE FROM orders");
	const { changes } = rowsIn(await plan({ kind: "database.delete", ...customer }, context));
	expect(changes[0]!.before![1]).not.toContain("planted");
	expect(changes[0]!.before![1]).toContain("[hidden: looks like a password]");
	const name = "x [hidden 1: looks like a password]";
	const update: OperationInput = { kind: "database.update", ...customer, set: { name } };
	expect(await refusal(plan(update, context))).toMatch(/stand-in/);
	const insert: OperationInput = { ...add, rows: [{ state: name }] } as OperationInput;
	expect(await refusal(plan(insert, context))).toMatch(/stand-in/);
});

test("conditions tell nothing about columns that the reading role can't see", async () => {
	const context = await setup();
	await admin.query(`REVOKE SELECT ON customers FROM airlock_read;
		GRANT SELECT (id) ON customers TO airlock_read; DELETE FROM orders`);
	const asked = (...where: object[]) =>
		plan({ ...remove, table: table("customers"), where } as OperationInput, context);
	const messages = [
		{ is: "=", value: "Customer 1" },
		{ is: "=", value: "Nobody" },
		{ is: ">", value: "" },
		{ is: "in", value: ["Customer 1"] },
		{ is: "null" },
		{ is: "not null" },
	].map((condition) =>
		refusal(asked({ column: "id", is: "=", value: 1 }, { column: "name", ...condition })),
	);
	expect(new Set(await Promise.all(messages))).toEqual(
		new Set(["Agents may not read name, so it can't be used to choose rows."]),
	);
	expect((await asked({ column: "id", is: "=", value: 1 })).rows).toBe(1);
	// Without the schema, or without the role, nothing in it can be read either.
	await admin.query(
		"REVOKE USAGE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO airlock_write",
	);
	expect(await refusal(asked({ column: "id", is: "=", value: 1 }))).toMatch(/may not read id/);
	context.settings.databases.shop!.readUrl = readUrl.replace("airlock_read", "nobody_here");
	expect(await refusal(asked({ column: "id", is: "=", value: 1 }))).toMatch(/may not read id/);
});
