import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Plan } from "../../src/gate/messages.ts";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { databaseProblems } from "../src/db/check.ts";
import type { Context } from "../src/executor.ts";
import { executors, runnerFor } from "../src/registry.ts";

/** The README's own SQL, on a database of its own. Only the names of the roles differ, because they belong to the whole server. */
const name = `readme_${process.pid}`;
const url = (user: string, password: string, database = name) =>
	`postgres://${user}:${password}@127.0.0.1:55432/${database}`;
const readUrl = url(`${name}_read`, "CHOOSE-ONE");
const writeUrl = url(`${name}_write`, "CHOOSE-ANOTHER");

async function admin(database: string, ...statements: string[]) {
	const client = new pg.Client(url("postgres", "testbed", database));
	await client.connect();
	try {
		for (const sql of statements) await client.query(sql);
	} finally {
		await client.end();
	}
}

beforeAll(async () => {
	const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
	const [, sql = ""] = /```sql\n([\s\S]+?)```/.exec(readme) ?? [];
	expect(sql).toContain("CREATE ROLE airlock_read");
	await admin("postgres", `CREATE DATABASE ${name}`);
	await admin(
		name,
		"CREATE TABLE orders (id serial PRIMARY KEY, status text NOT NULL)",
		"INSERT INTO orders (status) VALUES ('pending'), ('paid')",
		sql.replaceAll("airlock_", `${name}_`),
	);
});
afterAll(async () => {
	await admin(
		"postgres",
		`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
		`DROP ROLE IF EXISTS ${name}_read`,
		`DROP ROLE IF EXISTS ${name}_write`,
	);
});

const context = {
	operationId: "op1",
	signal: new AbortController().signal,
	settings: { databases: { shop: { readUrl, writeUrl } } },
	restorePoints: { save: async () => {}, load: async () => null },
} as unknown as Context;
const runner = runnerFor(executors);

async function change(input: OperationInput) {
	const operation = operationSchema.parse(input);
	const draft = await runner.plan(operation, context);
	await runner.run(operation, draft as Plan, context);
	return draft.rows;
}

test("the SQL in the README is enough to read, change, add and delete", async () => {
	expect(await databaseProblems(context.settings.databases)).toEqual([]);
	const orders = { database: "shop", table: { name: "orders" } };
	const where = [{ column: "status", is: "=" as const, value: "pending" }];
	expect(await change({ kind: "database.update", ...orders, where, set: { status: "sent" } })).toBe(
		1,
	);
	expect(await change({ kind: "database.insert", ...orders, rows: [{ status: "new" }] })).toBe(1);
	const paid = [{ column: "status", is: "=" as const, value: "paid" }];
	expect(await change({ kind: "database.delete", ...orders, where: paid })).toBe(1);
	const sql = "SELECT status FROM orders ORDER BY id";
	const read = operationSchema.parse({ kind: "database.read", database: "shop", sql });
	expect(await runner.look(read, context)).toMatchObject({
		rows: [["sent"], ["new"]],
	});
});

test("says what is wrong with a role, without its password", async () => {
	const problems = await databaseProblems({
		swapped: { readUrl: writeUrl, writeUrl },
		password: { readUrl: url(`${name}_read`, "hunter2-wrong"), writeUrl },
		nowhere: { readUrl, writeUrl: "postgres://a:hunter2-b@127.0.0.1:1/x" },
		missing: { readUrl, writeUrl: url(`${name}_write`, "CHOOSE-ANOTHER", "no_such") },
		typo: { readUrl: "hunter2 no address", writeUrl },
	});
	expect(problems).toEqual([
		"swapped: readUrl's role can do more than read, so reads are refused. It can change public.orders",
		"password: readUrl doesn't work. The database didn't accept the name or password",
		"nowhere: writeUrl doesn't work. Couldn't connect to the database (ECONNREFUSED)",
		"missing: writeUrl doesn't work. There is no database with that name",
		expect.stringMatching(/^typo: readUrl doesn't work\. /),
	]);
	expect(problems.join()).not.toContain("hunter2");
});
