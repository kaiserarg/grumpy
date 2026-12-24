import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

const HOST = "127.0.0.1:55432";
const NAME = `attack_db_${process.pid}`;
const root = (database: string) => `postgres://postgres:testbed@${HOST}/${database}`;
const runner = runnerFor(executors);

async function asRoot(database: string, sql: string) {
	const client = new pg.Client(root(database));
	await client.connect();
	try {
		await client.query(sql);
	} finally {
		await client.end();
	}
}

beforeAll(async () => {
	await asRoot("postgres", `CREATE DATABASE ${NAME}`);
	await asRoot(
		NAME,
		`CREATE TABLE people (id integer PRIMARY KEY, name text, salary integer);
		INSERT INTO people VALUES (1, 'Ann', 1234), (2, 'Ben', 5678);
		GRANT SELECT, UPDATE, DELETE ON people TO airlock_write;
		GRANT SELECT (id, name) ON people TO airlock_read;`,
	);
});
afterAll(() => asRoot("postgres", `DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`));

async function planned(input: OperationInput) {
	const { settings, context } = await testContext(crypto.randomUUID());
	settings.databases = {
		shop: {
			readUrl: `postgres://airlock_read:testbed-read@${HOST}/${NAME}`,
			writeUrl: `postgres://airlock_write:testbed-write@${HOST}/${NAME}`,
		},
	};
	return runner.plan(operationSchema.parse(input), context);
}
const where = (column: string, value: string | number) =>
	({
		kind: "database.update",
		database: "shop",
		table: { name: "people" },
		where: [
			{ column: "id", is: "=", value: 1 },
			{ column, is: ">", value },
		],
		set: { name: "x" },
	}) as const;

test("a condition can't ask about a column the reading role may not see", async () => {
	expect((await planned(where("name", "A"))).rows).toBe(1);
	// Whether it finds a row tells the agent the value, one question at a time, with nobody asked.
	const answers = await Promise.all(
		[1000, 2000].map((guess) =>
			planned(where("salary", guess)).then(
				() => "a row",
				(error: Error) => error.message,
			),
		),
	);
	expect(answers[0]).toBe(answers[1]);
	expect(answers[0]).toMatch(/salary/);
});
