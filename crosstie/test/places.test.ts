// Repositories that aren't a plain folder with everything in it, and machines that aren't yours.

import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { open } from "../src/index.ts";
import { canonical, idOf } from "../src/log.ts";
import type { By, Crosstie, RememberInput, State } from "../src/types.ts";
import { fact, repo, sh, temp } from "./repo.ts";

vi.setConfig({ testTimeout: 60_000 });

const opened: Crosstie[] = [];
afterEach(() => {
	vi.useRealTimers();
	for (const memory of opened.splice(0)) memory.close();
});
async function enter(root: string) {
	const memory = await open(root);
	opened.push(memory);
	return memory;
}
const me: By = { agent: "test", trust: "agent" };
async function learn(memory: Crosstie, claim: string, more: Partial<RememberInput> = {}) {
	const kept = await memory.remember({ kind: "fact", claim, by: me, ...more });
	if (kept.status !== "kept") throw new Error(`Known already: ${kept.piece.claim}`);
	return kept.piece.id;
}
const states = async (memory: Crosstie, at?: string): Promise<Record<string, State>> =>
	Object.fromEntries((await memory.standing(at)).map(({ piece, state }) => [piece.claim, state]));
const server = (port: number, eol = "\n") =>
	`export const port = ${port};\n\nexport function start() {\n\treturn port;\n}\n`.replaceAll("\n", eol);
function commit(root: string, files: Record<string, string | Buffer>, message = "Change") {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(root, name, ".."), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	sh(root, "add", "-A");
	sh(root, "commit", "-q", "-m", message);
	return sh(root, "rev-parse", "HEAD");
}
const clone = (from: string, ...how: string[]) => {
	const to = join(temp(), "clone");
	execFileSync("git", ["clone", "-q", ...how, `file://${from}`, to], { stdio: "pipe" });
	return to;
};
/** Writes lines into the log the way someone with write access to it could. */
function plant(root: string, lines: string[], path = "2026-07/14/a.jsonl") {
	const git = (args: string[], input = "") =>
		execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", ...args], {
			cwd: root,
			input,
			encoding: "utf8",
			stdio: "pipe",
		}).trim();
	let tree = git(["hash-object", "-w", "--stdin"], `${lines.join("\n")}\n`);
	let kind = "100644 blob";
	for (const name of path.split("/").reverse()) {
		tree = git(["mktree"], `${kind} ${tree}\t${name}\n`);
		kind = "040000 tree";
	}
	git(["update-ref", "refs/crosstie/log", git(["commit-tree", "-m", "x", tree])]);
}
const sealed = (event: object) => canonical({ ...event, id: idOf(event) });

describe("the repository", () => {
	test("SHA-256: branches, reverts and squashes work the same", async () => {
		const root = temp();
		sh(root, "init", "-q", "-b", "main", "--object-format=sha256");
		commit(root, { "server.ts": server(1) });
		const memory = await enter(root);
		const change = commit(root, { "server.ts": server(2) });
		await learn(memory, "The proxy needs port two.");
		await learn(memory, "The port is 2.", { ties: ["server.ts#port"] });
		sh(root, "switch", "-qc", "side");
		commit(root, { "b.txt": "b\n" });
		await learn(memory, "Side work has a file named b.");
		commit(root, { "c.txt": "c\n" });
		sh(root, "switch", "-q", "main");
		commit(root, { "d.txt": "d\n" });
		expect((await states(memory))["Side work has a file named b."]).toBe("elsewhere");
		sh(root, "merge", "-q", "--squash", "side");
		sh(root, "commit", "-qm", "side");
		expect((await states(memory))["Side work has a file named b."]).toBe("holds");
		sh(root, "revert", "--no-edit", change);
		expect(await states(memory)).toMatchObject({
			"The proxy needs port two.": "undone",
			"The port is 2.": "undone",
		});
		const other = clone(root);
		expect(await (await enter(other)).sync()).toMatchObject({ got: 3 });
	});

	const [major = 0, minor = 0] = execFileSync("git", ["version"], { encoding: "utf8" })
		.match(/\d+/g)!
		.map(Number);
	test.skipIf(major === 2 && minor < 45)(
		"reftable: what was amended and rebased, in two worktrees",
		async () => {
			const root = temp();
			sh(root, "init", "-q", "-b", "main", "--ref-format=reftable");
			commit(root, { "a.txt": "a\n" });
			const side = join(temp(), "side");
			sh(root, "worktree", "add", "-q", "-b", "side", side);
			const memory = await enter(side);
			commit(side, { "b.txt": "b 1\n" }, "one");
			await learn(memory, "File b has a number.");
			writeFileSync(join(side, "b.txt"), "b 2\n");
			sh(side, "commit", "-qa", "--amend", "-m", "another title");
			expect(await states(memory)).toEqual({ "File b has a number.": "holds" });
			commit(root, { "c.txt": "c\n" });
			sh(side, "rebase", "-q", "main");
			expect(await states(memory)).toEqual({ "File b has a number.": "holds" });
			expect(await states(await enter(root))).toEqual({ "File b has a number.": "elsewhere" });
		},
	);

	test("a partial clone reads its memory without the remote, and doubts what it can't see", async () => {
		const root = repo({ "server.ts": server(1), "b.txt": "b\n" });
		sh(root, "config", "uploadpack.allowFilter", "true");
		const memory = await enter(root);
		commit(root, { "server.ts": server(2) });
		await learn(memory, "The port is 2.", { ties: ["server.ts#port"] });
		await learn(memory, "The proxy needs port two.");
		sh(root, "revert", "--no-edit", "HEAD");
		await learn(memory, "The port is 1.", { ties: ["server.ts#port"] });
		const part = clone(root, "--filter=blob:none");
		const theirs = await enter(part);
		await theirs.sync();
		renameSync(root, `${root}-gone`);
		try {
			// Another process, that has read nothing yet.
			const later = await enter(part);
			const now = await states(later);
			expect(now["The port is 1."]).toBe("holds");
			expect(now["The port is 2."]).not.toBe("holds");
			expect(now["The proxy needs port two."]).toBe("undone");
			expect((await later.recall({ query: "port" })).text).toContain("The port is 1.");
			await learn(later, "Written without a remote.");
		} finally {
			renameSync(`${root}-gone`, root);
		}
	});

	test("the log in a shallow clone is whole, and goes back", async () => {
		const root = repo({ "server.ts": server(1) });
		const memory = await enter(root);
		await learn(memory, "The port is 1.", { ties: ["server.ts#port"] });
		commit(root, { "b.txt": "b\n" });
		await learn(memory, "File b matters to nobody.");
		const short = await enter(clone(root, "--depth=1"));
		await short.sync();
		expect(await states(short)).toEqual({ "The port is 1.": "holds", "File b matters to nobody.": "holds" });
		await learn(short, "Learned in the shallow clone.");
		expect(await short.sync()).toEqual({ sent: 1, got: 0 });
		expect((await states(memory))["Learned in the shallow clone."]).toBe("holds");
	});

	test("a sparse checkout: a file that isn't on disk is not gone", async () => {
		const root = repo();
		commit(root, { "x/a.ts": server(1), "y/b.ts": server(2) });
		const memory = await enter(root);
		await learn(memory, "The other port is 2.", { ties: ["y/b.ts#port"] });
		sh(root, "sparse-checkout", "set", "x");
		expect(await states(memory)).toEqual({ "The other port is 2.": "holds" });
	});

	test("a submodule has its own memory, and its files can't be tied from outside", async () => {
		const inner = repo({ "lib.ts": server(3) });
		const root = repo();
		sh(root, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", inner, "lib");
		sh(root, "commit", "-qm", "lib");
		const memory = await enter(root);
		const module = await enter(join(root, "lib"));
		await learn(module, "The library uses port 3.", { ties: ["lib.ts#port"] });
		expect(await states(memory)).toEqual({});
		await expect(learn(memory, "The library uses port 3.", { ties: ["lib/lib.ts#port"] })).rejects.toThrow(
			/lib is another repository/,
		);
		commit(join(root, "lib"), { "lib.ts": server(4) });
		expect(await states(module)).toEqual({ "The library uses port 3.": "check" });
		await learn(memory, "The library is pinned.");
		sh(root, "add", "lib");
		sh(root, "commit", "-qm", "newer lib");
		expect(await states(memory)).toEqual({ "The library is pinned.": "holds" });
	});

	test("worktrees: a rebase in one, seen from the other, and a worktree of a bare repository", async () => {
		const bare = join(temp(), "bare.git");
		execFileSync("git", ["clone", "-q", "--bare", repo({ "server.ts": server(1) }), bare], { stdio: "pipe" });
		const [one, two] = [join(temp(), "one"), join(temp(), "two")];
		sh(bare, "worktree", "add", "-q", one, "main");
		sh(bare, "worktree", "add", "-q", "-b", "side", two);
		const memory = await enter(two);
		commit(two, { "server.ts": server(2) });
		await learn(memory, "The proxy needs port two.");
		commit(one, { "b.txt": "b\n" });
		sh(two, "rebase", "-q", "main");
		const [mine, theirs] = [await states(memory), await states(await enter(one))];
		expect(mine).toEqual({ "The proxy needs port two.": "holds" });
		expect(theirs).toEqual({ "The proxy needs port two.": "elsewhere" });
	});

	test("nobody has told git who they are, and git notes every ref", async () => {
		const root = repo();
		sh(root, "config", "user.useConfigOnly", "true");
		sh(root, "config", "core.logAllRefUpdates", "always");
		sh(root, "config", "transfer.fsckObjects", "true");
		const other = clone(root);
		for (const [key, value] of [
			["user.useConfigOnly", "true"],
			["core.logAllRefUpdates", "always"],
			["transfer.fsckObjects", "true"],
		])
			sh(other, "config", key!, value!);
		const [a, b] = [await enter(root), await enter(other)];
		await learn(a, "Learned on the first machine.");
		await learn(b, "Learned on the second machine.");
		expect(await b.sync()).toEqual({ sent: 1, got: 1 });
		expect(Object.keys(await states(a)).sort()).toEqual([
			"Learned on the first machine.",
			"Learned on the second machine.",
		]);
	});
});

describe("files", () => {
	test("CRLF on disk and LF in git, in any order", async () => {
		const root = repo({ "server.ts": server(1), "notes.txt": "one\ntwo\nthree\n" });
		const memory = await enter(root);
		await learn(memory, "The port is 1.", { ties: ["server.ts#port"] });
		await learn(memory, "The notes count.", { ties: ["notes.txt:2-3"] });
		await learn(memory, "The notes are whole.", { ties: ["notes.txt"] });
		sh(root, "config", "core.autocrlf", "true");
		writeFileSync(join(root, "server.ts"), server(1, "\r\n"));
		writeFileSync(join(root, "notes.txt"), "one\r\ntwo\r\nthree\r\n");
		const fine = { "The port is 1.": "holds", "The notes count.": "holds", "The notes are whole.": "holds" };
		expect(await states(memory)).toEqual(fine);
		await learn(memory, "Start gives the port.", { ties: ["server.ts#start"] });
		sh(root, "config", "core.autocrlf", "false");
		commit(root, {}, "CRLF in git too");
		expect(await states(memory)).toEqual({ ...fine, "Start gives the port.": "holds" });
	});

	test("names in other scripts, with tabs, quotes and bytes that aren't UTF-8", async () => {
		const names = ["日本/サーバー.ts", 'say "hi" -> x.ts', "ünï/ö.ts", "ta\tb.txt"];
		const root = repo();
		commit(root, Object.fromEntries(names.map((name) => [name, server(1)])));
		execFileSync("sh", ["-c", "printf x > \"$(printf 'a\\377b.txt')\"; git add -A"], { cwd: root });
		sh(root, "commit", "-qm", "bytes");
		const memory = await enter(root);
		for (const [i, name] of names.slice(0, 3).entries())
			await learn(memory, `File number ${i} has a port.`, { ties: [`${name}#port`] });
		await expect(learn(memory, "The tab counts.", { ties: ["ta\tb.txt"] })).rejects.toThrow(/tab|control/);
		sh(root, "mv", names[0]!, "server.ts");
		sh(root, "commit", "-qm", "English");
		expect(new Set(Object.values(await states(memory)))).toEqual(new Set(["holds"]));
		commit(root, { "server.ts": server(2), [names[1]!]: server(2) });
		expect(Object.values(await states(memory))).toEqual(["check", "check", "holds"]);
	});

	test("a file of 20 MB, changed and reverted, doesn't stop anything", async () => {
		const root = repo({ "server.ts": server(1) });
		const memory = await enter(root);
		const big = Buffer.alloc(20_000_000, "some text on a line of its own\n");
		commit(root, { "data.csv": big });
		await learn(memory, "The data has one column.", { ties: ["data.csv"] });
		await learn(memory, "Learned with the data.");
		big.write("other");
		commit(root, { "data.csv": big });
		expect(await states(memory)).toEqual({
			"The data has one column.": "check",
			"Learned with the data.": "holds",
		});
		sh(root, "revert", "--no-edit", "HEAD~1..HEAD");
		sh(root, "rm", "-q", "data.csv");
		commit(root, {}, "No data");
		expect((await states(memory))["Learned with the data."]).toBe("undone");
	});
});

describe("other people's machines", () => {
	test("a clock that runs ahead doesn't win for ever", async () => {
		const root = repo({ "server.ts": server(1) });
		const theirs = await enter(root);
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2031-01-01T00:00:00Z") });
		const port = await learn(theirs, "The public port is 80.", { slot: "port", value: "80" });
		const proxy = await learn(theirs, "The proxy needs that port.", { from: [port] });
		const host = await learn(theirs, "The host is remote.");
		await theirs.refute(host, "It is local.", me);
		vi.useRealTimers();
		const memory = await enter(root);
		expect((await memory.confirm(host, me)).state).toBe("holds");
		await memory.refute(host, "It is local after all.", me);
		expect((await states(memory))["The host is remote."]).toBe("refuted");
		await learn(memory, "The public port is 443.", { slot: "port", value: "443" });
		expect(await states(memory)).toMatchObject({
			"The public port is 80.": "replaced",
			"The public port is 443.": "holds",
			"The proxy needs that port.": "shaken",
		});
		expect((await memory.confirm(proxy, me)).state).toBe("holds");
	});

	test("lines made to break the reader are reported, and the rest is read", async () => {
		const root = repo();
		const deep = (n: number) => "[".repeat(n) + "]".repeat(n);
		const good = fact("This one is fine.") as object;
		const odd = { ...fact("This one has odd marks. \ud800 \u202e"), extra: { __proto__: null, a: 1 } };
		const [x, y] = [fact("One of a circle."), fact("Two of a circle.")].map((e) => ({ ...e }) as object);
		plant(root, [
			`{"claim":"Deep.","extra":${deep(100_000)},"t":"piece"}`,
			canonical({ ...fact("Deep."), id: "a".repeat(26) }).replace("{", `{"aa":${deep(100_000)},`),
			sealed(good),
			sealed(odd),
			sealed({ ...x, from: [idOf(y!)], replaces: [idOf(y!)] }),
			sealed({ ...y, from: [idOf(x!)], replaces: [idOf(x!)] }),
			sealed(fact("Far away.", { on: "9999-12-31T23:59:59.999Z", slot: "s", value: "1" })),
			sealed(fact("A long time ago.", { on: "0000-01-01T00:00:00.000Z" })),
			sealed(fact("Outside the repository.", { ties: [{ path: "../../etc/passwd", hash: "x" }] })),
			sealed(fact("Tied to a folder.", { ties: [{ path: "a.txt/b", hash: "x" }] })),
			"\u0000\u0001",
			'{"__proto__":{"t":"piece"}}',
			"null",
		]);
		const memory = await enter(root);
		const now = await states(memory);
		expect(now["This one is fine."]).toBe("holds");
		expect(now["Outside the repository."]).toBeUndefined();
		expect(now["Tied to a folder."]).not.toBe("holds");
		// And one can still write, also after an event from the last moment there is.
		await learn(memory, "The setting is two.", { slot: "s", value: "2" });
		expect(await states(memory)).toMatchObject({
			"Far away.": "replaced",
			"The setting is two.": "holds",
		});
	});

	test("two machines write, one throws the shared log away, and nothing is lost", async () => {
		const hub = join(temp(), "hub.git");
		const root = repo({ "server.ts": server(1) });
		execFileSync("git", ["clone", "-q", "--bare", root, hub], { stdio: "pipe" });
		const [a, b] = [await enter(clone(hub)), await enter(clone(hub))];
		const port = await learn(a, "The port is 1.", { ties: ["server.ts#port"] });
		await a.sync();
		await b.sync();
		await learn(b, "Learned on b.");
		await a.refute(port, "It isn't.", me);
		await b.confirm(port, me);
		await b.sync();
		// Someone force-pushes a log of their own.
		const c = clone(hub);
		await learn(await enter(c), "Learned on c.");
		sh(c, "push", "-q", "--force", "origin", "refs/crosstie/log:refs/crosstie/log");
		await a.sync();
		await b.sync();
		await a.sync();
		expect(await states(a)).toEqual(await states(b));
		expect(Object.keys(await states(a)).sort()).toEqual(["Learned on b.", "Learned on c.", "The port is 1."]);
	});

	test("a log that is something else, and one that was deleted", async () => {
		const hub = repo();
		const root = clone(hub);
		const memory = await enter(root);
		await learn(memory, "The printer is on the first floor.");
		sh(hub, "update-ref", "refs/crosstie/log", sh(hub, "rev-parse", "HEAD:a.txt"));
		await expect(memory.sync()).rejects.toThrow(/isn't a log/);
		sh(hub, "update-ref", "refs/crosstie/log", sh(hub, "rev-parse", "HEAD"));
		await memory.sync();
		expect(await states(memory)).toEqual({ "The printer is on the first floor.": "holds" });
		sh(hub, "update-ref", "-d", "refs/crosstie/log");
		await memory.sync();
		expect(sh(hub, "cat-file", "-t", "refs/crosstie/log")).toBe("commit");
		expect(await states(memory)).toEqual({ "The printer is on the first floor.": "holds" });
	});
});
