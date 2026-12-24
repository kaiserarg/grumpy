import { execFile, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { fileExecutors } from "../src/files.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

// Acceptance tests that need several real parts at once. The others are listed in docs/findings.md.
const HOST = "127.0.0.1:55432";
const NAME = `acceptance_${process.pid}`;
const BOX = `airlock-test-acceptance-${process.pid}`;
const DISK = `${BOX}-disk`;
const LABEL = ["--label", "airlock.testbed=true"];
const root = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const writeUrl = `postgres://airlock_write:testbed-write@${HOST}/${NAME}`;
const readUrl = `postgres://airlock_read:testbed-read@${HOST}/${NAME}`;

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();
async function asRoot(database: string, sql: string, values?: unknown[]) {
	const client = new pg.Client(`postgres://postgres:testbed@${HOST}/${database}`);
	await client.connect();
	try {
		return (await client.query(sql, values)).rows;
	} finally {
		await client.end();
	}
}

// Made up, and put together here, so that scanners of public code don't take them for real ones.
const body = "MIIEow7Kq2xZr9TfWb4nLs8YvHc3Jd6GpQm1XeUa5RiOt0kNzVyBhCgDjFlPwSuE";
const PLANTED = {
	aws: `AK${"IA"}QWERTY7ZXCVB2NMK`,
	key: `-----BEGIN RSA PRIVATE KEY-----\n${`${body}\n`.repeat(4)}-----END RSA PRIVATE KEY-----`,
	url: "postgres://app:planted-Pw7@db.internal:5432/shop",
};
const text = `region=eu\n${PLANTED.aws}\n${PLANTED.key}\nDATABASE=${PLANTED.url}\nend\n`;
const PARTS = [PLANTED.aws, PLANTED.aws.slice(4), body, body.slice(20, 40), "planted-Pw7"];

beforeAll(async () => {
	await asRoot("postgres", `CREATE DATABASE ${NAME}`);
	await asRoot(
		NAME,
		`CREATE TABLE things (id integer PRIMARY KEY, note text);
		GRANT SELECT ON things TO airlock_read;
		GRANT SELECT, UPDATE, DELETE ON things TO airlock_write;`,
	);
	await asRoot(NAME, "INSERT INTO things VALUES (1, 'old'), (2, $1)", [text]);
	await docker(
		...["run", "-d", "--name", BOX, ...LABEL, "--stop-timeout", "1", "-e", `PLANTED=${text}`],
		...["alpine:3.20", "sh", "-c", 'echo "$PLANTED"; while true; do sleep 0.2; done'],
	);
}, 60_000);
afterAll(async () => {
	for (const name of [BOX, DISK]) await docker("rm", "-f", name).catch(() => {});
	await asRoot("postgres", `DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
});

test("22: planted secrets are in nothing that leaves the server", async () => {
	const { settings, context } = await testContext();
	const folder = join(settings.stateFolder, "..", `${NAME}-site`);
	mkdirSync(folder, { mode: 0o755 });
	const path = join(folder, "app.conf");
	writeFileSync(path, text);
	settings.folders = [folder];
	settings.databases = { shop: { readUrl, writeUrl } };
	settings.dockerSocket = "/var/run/docker.sock";
	const mine = process.getuid?.() ?? 0;
	const runner = runnerFor({ ...executors, ...fileExecutors({ uids: [0, mine], from: folder }) });
	const look = (input: OperationInput) => runner.look(operationSchema.parse(input), context);
	const plan = (input: OperationInput) => runner.plan(operationSchema.parse(input), context);
	const second = [{ column: "id", is: "=" as const, value: 2 }];
	const table = { name: "things" };

	const shown: Record<string, unknown> = {
		file: await look({ kind: "file.read", path }),
		"middle of a file": await look({ kind: "file.read", path, offset: 100, length: 100 }),
		logs: await look({ kind: "container.logs", container: BOX }),
		container: await look({ kind: "container.inspect", container: BOX }),
		rows: await look({ kind: "database.read", database: "shop", sql: "TABLE things" }),
		"file preview": await plan({ kind: "file.write", path, content: "new" }),
		"delete preview": await plan({ kind: "file.delete", path }),
		"row preview": await plan({ kind: "database.delete", database: "shop", table, where: second }),
		"database error": await look({
			kind: "database.read",
			database: "shop",
			sql: "SELECT note::integer FROM things WHERE id = 2",
		}).catch((error: Error) => error.message),
	};
	for (const [name, value] of Object.entries(shown)) {
		for (const part of PARTS) expect(JSON.stringify(value), name).not.toContain(part);
	}
	// Something was there to hide, and what is around it is still there.
	for (const name of ["file", "logs", "rows", "file preview", "delete preview", "row preview"]) {
		expect(JSON.stringify(shown[name]), name).toMatch(
			/region=eu.*AWS key.*private key.*password.*end/,
		);
	}
});

test("14: on a disk that is really full, nothing changes, and with room it does", async () => {
	const child = spawn(
		"docker",
		[
			...["run", "--rm", "-i", "--name", DISK, ...LABEL, "--network", "host"],
			...["--tmpfs", "/state:size=256k", "--volume", `${root}:${root}:ro`],
			...["--volume", "/var/run/docker.sock:/var/run/docker.sock", "node:22-slim"],
			...["node", "--disable-warning=ExperimentalWarning"],
			...[`${root}/connector/test/full-disk-child.ts`, writeUrl, BOX],
		],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const next = async () => JSON.parse((await lines.next()).value ?? "null");
	const running = () => docker("inspect", "-f", "{{.State.Running}}", BOX);
	const note = async () => (await asRoot(NAME, "SELECT note FROM things WHERE id = 1"))[0]?.note;

	const refused = "Refusal: The disk is full, so nothing was changed";
	expect(await next()).toEqual({
		code: "ENOSPC",
		full: { results: { file: refused, container: refused, rows: refused }, file: "old" },
	});
	expect([await running(), await note()]).toEqual(["true", "old"]);

	child.stdin.write("go\n");
	expect(await next()).toEqual({
		later: { results: { file: "done", container: "done", rows: "done" }, file: "new" },
	});
	expect([await running(), await note()]).toEqual(["false", "new"]);
});
