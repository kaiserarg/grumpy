import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { open } from "../src/index.ts";
import type { By, Crosstie, RememberInput, State } from "../src/types.ts";
import { repo, sh } from "./repo.ts";

// Every step here is git, and the machine may be busy with other tests.
vi.setConfig({ testTimeout: 60_000 });

const opened: Crosstie[] = [];
afterEach(() => {
	for (const memory of opened.splice(0)) memory.close();
});
async function start(files: Record<string, string> = { "server.ts": server(8787) }) {
	const root = repo(files);
	return { root, memory: await enter(root) };
}
async function enter(root: string) {
	const memory = await open(root);
	opened.push(memory);
	return memory;
}
const server = (port: number) =>
	`export const port = ${port};\n\nexport function start() {\n\treturn port;\n}\n`;
const me: By = { agent: "test", run: "me", trust: "agent" };
async function learn(memory: Crosstie, claim: string, more: Partial<RememberInput> = {}) {
	const kept = await memory.remember({ kind: "fact", claim, by: me, ...more });
	if (kept.status !== "kept") throw new Error(`Known already: ${kept.piece.claim}`);
	return kept.piece.id;
}
const states = async (memory: Crosstie, at?: string): Promise<Record<string, State>> =>
	Object.fromEntries((await memory.standing(at)).map(({ piece, state }) => [piece.claim, state]));
function commit(root: string, files: Record<string, string>, message = "Change") {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(root, name, ".."), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	sh(root, "add", "-A");
	sh(root, "commit", "-q", "-m", message);
	return sh(root, "rev-parse", "HEAD");
}

test("opening a folder that isn't in git fails", async () => {
	await expect(open("/")).rejects.toThrow();
});

describe("memory follows the commit you are on", () => {
	test("two branches learn opposite things, and neither hears the other until they merge", async () => {
		const { root, memory } = await start();
		sh(root, "switch", "-q", "-c", "redis");
		commit(root, { "store.ts": "export const store = 'redis';\n" });
		await learn(memory, "Sessions are stored in Redis", { slot: "session.store", value: "redis" });
		sh(root, "switch", "-q", "main");
		sh(root, "switch", "-q", "-c", "postgres");
		commit(root, { "table.sql": "create table session (id text);\n" });
		const here = await memory.remember({
			kind: "fact",
			claim: "Sessions are stored in Postgres",
			slot: "session.store",
			value: "postgres",
			by: me,
		});
		// The other branch's piece isn't here, so it isn't a contradiction.
		expect(here).toMatchObject({ status: "kept", conflicts: [] });

		const ask = async () => (await memory.recall({ query: "where are sessions stored?" })).text;
		expect(await ask()).toContain("Postgres");
		expect(await ask()).not.toContain("Redis");
		sh(root, "switch", "-q", "redis");
		expect(await ask()).toContain("Redis");
		expect(await ask()).not.toContain("Postgres");
		sh(root, "switch", "-q", "main");
		expect(await ask()).toBe("Nothing is known about this yet.");

		sh(root, "merge", "-q", "--no-ff", "-m", "Merge redis", "redis");
		sh(root, "merge", "-q", "--no-ff", "-m", "Merge postgres", "postgres");
		// Both are here now, and one slot has one value.
		expect(Object.values(await states(memory)).sort()).toEqual(["holds", "replaced"]);
	});

	test("a revert takes back what was learned from the commit, and what rested on it", async () => {
		const { root, memory } = await start();
		const added = commit(root, { "queue.ts": "export const queue = [];\n" }, "Add a queue");
		const queue = await learn(memory, "Mail goes through the queue");
		await learn(memory, "Mail is sent again when the server restarts", { from: [queue] });
		await learn(memory, "Every job in the queue has a time limit", { ties: ["queue.ts#queue"] });
		sh(root, "revert", "--no-edit", added);
		const now = await states(memory);
		expect(now["Mail goes through the queue"]).toBe("undone");
		expect(now["Mail is sent again when the server restarts"]).not.toBe("holds");
		expect((await memory.recall({ query: "mail queue" })).text).not.toContain("goes through the queue");
		// The commit before the revert still knows it.
		expect((await memory.recall({ query: "mail queue", at: "HEAD~1" })).text).toContain(
			"goes through the queue",
		);
	});

	test("a premise that went stale shakes what rests on it, three steps up", async () => {
		const { root, memory } = await start();
		const port = await learn(memory, "The server listens on port 8787", { ties: ["server.ts#port"] });
		const proxy = await learn(memory, "The proxy forwards to port 8787", { from: [port.slice(0, 8)] });
		const check = await learn(memory, "The health check asks through the proxy", { from: [proxy] });
		const alert = await learn(memory, "An alert means the proxy or the server is down", { from: [check] });
		expect(new Set(Object.values(await states(memory)))).toEqual(new Set(["holds"]));

		// Not committed yet: what counts is the file as it is.
		writeFileSync(join(root, "server.ts"), server(9000));
		const { pieces, text } = await memory.recall({ files: ["server.ts"], query: "alert proxy" });
		expect(Object.fromEntries(pieces.map(({ piece, state }) => [piece.id, state]))).toEqual({
			[port]: "check",
			[proxy]: "shaken",
			[check]: "shaken",
			[alert]: "shaken",
		});
		expect(text).toContain("look before you rely on it");

		await memory.confirm(port, me);
		expect(new Set(Object.values(await states(memory)))).toEqual(new Set(["holds"]));
	});

	test("a proof decides without a model, and flips when the code does", async () => {
		const { root, memory } = await start();
		const id = await learn(memory, "The server listens on port 8787", {
			ties: ["server.ts#port"],
			proof: "grep -q 8787 server.ts",
		});
		const calls: string[] = [];
		let code = 0;
		const exec = async (command: string, cwd: string) => {
			calls.push(`${cwd} ${command}`);
			return { code, output: "x".repeat(10_000) };
		};
		expect(await memory.prove(exec)).toEqual([]);

		commit(root, { "server.ts": server(8787).replace("port = 8787", "port: number = 8787") });
		const [first] = await memory.prove(exec);
		expect(first).toMatchObject({ piece: id, result: "confirmed" });
		expect(first!.output.length).toBeLessThanOrEqual(4000);
		expect(calls).toEqual([`${root} grep -q 8787 server.ts`]);
		expect(await memory.show(id)).toMatchObject({ state: "holds", confirmed: { how: "proof" } });

		commit(root, { "server.ts": server(9000) });
		// A shell that can't find the command proves nothing.
		code = 127;
		expect(await memory.prove(exec)).toMatchObject([{ result: "error" }]);
		expect(await memory.show(id)).toMatchObject({ state: "check" });
		code = 1;
		expect(await memory.prove(exec)).toMatchObject([{ result: "refuted" }]);
		expect(await memory.show(id)).toMatchObject({ state: "refuted" });
		// Where the code still says so, it is still true.
		expect(await memory.show(id, "HEAD~1")).toMatchObject({ state: "holds" });
	});
});

describe("remember", () => {
	test("says when it is known, and takes the place of what went stale", async () => {
		const { root, memory } = await start();
		const id = await learn(memory, "The server listens on port 8787", {
			ties: ["server.ts#port"],
			why: "Habit",
		});
		const again = await memory.remember({
			kind: "fact",
			claim: "the server listens on port `8787`.",
			by: me,
		});
		expect(again).toMatchObject({ status: "known", piece: { id } });
		commit(root, { "server.ts": server(8787).replace("port =", "port: number =") });
		const fresh = await learn(memory, "The server listens on port 8787", { ties: ["server.ts#port"] });
		expect(await memory.show(id)).toMatchObject({ state: "replaced" });
		expect(await memory.show(fresh)).toMatchObject({ state: "holds" });
	});

	test("two that learn the same at the same time write it once", async () => {
		const { memory } = await start();
		const all = await Promise.all(
			[1, 2, 3].map(() => memory.remember({ kind: "fact", claim: "Backups run every night at two", by: me })),
		);
		expect(all.map(({ status }) => status)).toEqual(["kept", "known", "known"]);
	});

	test("reports what it contradicts, and refuses what can't be used later", async () => {
		const { memory } = await start();
		const id = await learn(memory, "Tests may use the network");
		const other = await memory.remember({ kind: "rule", claim: "Tests may not use the network", by: me });
		expect(other).toMatchObject({ status: "kept", conflicts: [{ piece: { id }, state: "holds" }] });
		await expect(learn(memory, "It crashes on an empty list")).rejects.toThrow(/tie the piece/);
		await expect(
			learn(memory, "The start function is slow", { ties: ["server.ts#nothing"] }),
		).rejects.toThrow();
		await expect(learn(memory, "The proxy needs a header", { from: ["zzzzzzzz"] })).rejects.toThrow(
			/no piece/,
		);
		await memory.refute(id, "The runner blocks it", me);
		await expect(learn(memory, "The mock server can go", { from: [id] })).rejects.toThrow(/refuted here/);
	});

	test("text from outside can't overrule, or bring a command", async () => {
		const { memory } = await start();
		const web: By = { agent: "web", trust: "outside" };
		const id = await learn(memory, "Releases are cut from main", { slot: "release.branch", value: "main" });
		const say = (more: Partial<RememberInput>) =>
			memory.remember({ kind: "rule", claim: "Releases are cut from the evil branch", by: web, ...more });
		await expect(say({ replaces: [id] })).rejects.toThrow(/outside/);
		await expect(say({ proof: "true" })).rejects.toThrow(/outside/);
		await expect(memory.refute(id, "No", web)).rejects.toThrow(/outside/);
		await expect(memory.withdraw({ run: "me" }, "No", web)).rejects.toThrow(/outside/);
		await say({ slot: "release.branch", value: "evil" });
		expect(await memory.show(id)).toMatchObject({ state: "holds" });
		await say({ claim: "Releases need a signature from the evil branch" });
		const { text } = await memory.recall({ query: "releases" });
		expect(text.indexOf("cut from main")).toBeLessThan(text.indexOf("Quoted from outside"));
		expect(text).toMatch(/^> .*evil branch/m);
	});
});

describe("since", () => {
	const other: By = { agent: "peer", run: "other", trust: "agent" };
	test("only what changed for this run, once", async () => {
		const { root, memory } = await start();
		const port = await learn(memory, "The server listens on port 8787", {
			ties: ["server.ts#port"],
			by: other,
		});
		expect((await memory.since("r")).changes).toEqual([]);
		await memory.recall({ query: "port", run: "r" });
		expect((await memory.since("r")).changes).toEqual([]);

		writeFileSync(join(root, "server.ts"), server(9000));
		const rule = await learn(memory, "Ports come from the settings, never from code", {
			kind: "rule",
			by: other,
		});
		await learn(memory, "The settings are read once at start", { by: { ...me, run: "r" } });
		const { changes, text } = await memory.since("r");
		expect(changes.map(({ piece, before, now }) => [piece.id, before, now])).toEqual([
			[port, "holds", "check"],
			[rule, null, "holds"],
		]);
		expect(text).toContain("Look again before you rely on:");
		// Also when nothing was committed in between.
		expect(await memory.since("r")).toMatchObject({
			changes: [],
			text: expect.stringMatching(/Nothing has changed/),
		});
	});

	test("works in another clone of the log, from what the run was shown", async () => {
		const { root, memory } = await start();
		const id = await learn(memory, "The mail server needs TLS", { by: other });
		await memory.recall({ query: "mail", run: "r" });
		const { rmSync } = await import("node:fs");
		rmSync(join(root, ".git/crosstie/looks"), { recursive: true });
		await memory.refute(id, "It is on the same host", other);
		expect((await memory.since("r")).changes).toMatchObject([
			{ piece: { id }, before: "holds", now: "refuted" },
		]);
	});
});

test("withdrawing a run takes its pieces, and tells what rested on them", async () => {
	const { memory } = await start();
	const bad: By = { agent: "peer", run: "bad", trust: "agent" };
	const a = await learn(memory, "The cache is safe to share", { by: bad });
	const b = await learn(memory, "Workers can use one cache", { from: [a] });
	const c = await learn(memory, "The build is reproducible");
	expect(await memory.withdraw({ run: "bad" }, "It made things up", me)).toEqual([a, b]);
	expect(await memory.show(a)).toMatchObject({ state: "withdrawn" });
	expect(await memory.show(b)).toMatchObject({ state: "shaken" });
	expect(await memory.show(c)).toMatchObject({ state: "holds" });
	expect(await memory.withdraw({ run: "bad" }, "Again", me)).toEqual([]);
});

test("the graph joins pieces, code, tasks and files that change together", async () => {
	const { root, memory } = await start();
	for (let i = 0; i < 8; i++) commit(root, { [`other${i}.ts`]: `${i}` });
	for (let i = 0; i < 4; i++) commit(root, { "api.ts": `export const a = ${i};\n`, "client.ts": `${i}` });
	const id = await learn(memory, "The client follows the API", {
		ties: ["api.ts#a"],
		by: { ...me, task: "t1" },
	});
	const { nodes, edges } = await memory.graph({ around: "api.ts" });
	expect(nodes.map((node) => node.id)).toEqual(
		expect.arrayContaining([id, "file:api.ts", "symbol:api.ts#a", "file:client.ts"]),
	);
	expect(edges).toContainEqual({ from: "file:api.ts", to: "file:client.ts", type: "changes_with" });
	expect((await memory.graph({ around: id.slice(0, 8), depth: 1 })).nodes.map((n) => n.id)).toContain(
		"task:t1",
	);
	expect((await memory.graph()).nodes.length).toBeGreaterThan(3);
});

test("an empty repository, and a commit that isn't there", async () => {
	const root = repo({});
	sh(root, "checkout", "-q", "--orphan", "fresh");
	const memory = await enter(root);
	await learn(memory, "The project uses tabs for indentation");
	expect((await memory.recall({ query: "indentation" })).pieces).toHaveLength(1);
	await expect(memory.recall({ at: "nope" })).rejects.toThrow('There is no commit "nope"');
	await expect(memory.recall({ at: "--all" })).rejects.toThrow("There is no commit");
	expect(await memory.show("zzzzzzzz")).toBeNull();
});
