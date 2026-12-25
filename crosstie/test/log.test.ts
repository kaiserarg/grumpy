import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { Git } from "../src/git.ts";
import { canonical, idOf, Log, type NewEvent } from "../src/log.ts";
import type { Event } from "../src/types.ts";
import { fact, repo, sh, temp } from "./repo.ts";

const REF = "refs/crosstie/log";

async function open(root: string) {
	const git = await Git.open(root);
	const log = await Log.open(git);
	onTestFinished(() => {
		log.close();
		git.close();
	});
	return log;
}
const claims = (events: readonly Event[]) =>
	events.map((event) => (event.t === "piece" ? event.claim : event.t));
const treeOf = (root: string) => sh(root, "rev-parse", `${REF}^{tree}`);

/** Puts a commit with these files on the log's ref, the way a stranger with push access could. */
function plant(root: string, files: Record<string, string>, ref = REF) {
	const index = join(temp(), "index");
	process.env.GIT_INDEX_FILE = index;
	try {
		for (const [path, text] of Object.entries(files)) {
			const source = join(temp(), "f");
			writeFileSync(source, text);
			const oid = sh(root, "hash-object", "-w", source);
			sh(root, "update-index", "--add", "--cacheinfo", `100644,${oid},${path}`);
		}
		sh(root, "update-ref", ref, sh(root, "commit-tree", "-m", "x", sh(root, "write-tree")));
	} finally {
		delete process.env.GIT_INDEX_FILE;
	}
}
const line = (event: object) => canonical({ ...event, id: idOf(event) });

function child(...args: string[]) {
	return new Promise<void>((resolve, reject) => {
		const process_ = spawn(process.execPath, [join(import.meta.dirname, "append-child.ts"), ...args]);
		let errors = "";
		process_.stderr.on("data", (data) => {
			errors += data;
		});
		process_.on("close", (code) => (code === 0 ? resolve() : reject(new Error(errors))));
	});
}

test("an id depends on the content, not on the order of its fields or an id it already has", () => {
	const event = fact("Port is 8787");
	const turned = Object.fromEntries(Object.entries(event).reverse());
	expect(idOf(turned)).toBe(idOf(event));
	expect(idOf({ ...event, id: "x", why: undefined })).toBe(idOf(event));
	expect(idOf(event)).toMatch(/^[a-z2-7]{26}$/);
	// Fixed for good: another answer here means that every log out there stops matching.
	expect(idOf({ b: [1, "é"], a: { d: null, c: true } })).toBe("3nwbshu7eevgwz3mnwr6bvdrxr");
	expect(canonical({ b: [1, undefined], a: "\ud800\n" })).toBe('{"a":"\\ud800\\n","b":[1,null]}');
});

test("what is appended is read back, in order, once", async () => {
	const root = repo();
	const log = await open(root);
	expect(await log.events()).toEqual([]);
	expect(await log.tip()).toBeNull();
	const [late] = await log.append([fact("late", { on: "2026-08-01T00:00:00.000Z" })]);
	const kept = await log.append([fact("early"), fact("early"), fact("early")]);
	const tip = await log.tip();
	await log.append([fact("early")]);
	expect(await log.tip()).toBe(tip);
	expect(claims(await log.events())).toEqual(["early", "late"]);
	expect(await log.get(late!.id)).toEqual(late);
	expect(await log.get(kept[0]!.id)).toEqual(kept[0]);
	expect(await log.get("nope")).toBeNull();
});

test("nothing but the ref changes, whatever the repository is set up to do", async () => {
	const root = repo();
	const hooks = join(root, ".git", "hooks");
	mkdirSync(hooks, { recursive: true });
	for (const name of ["pre-commit", "commit-msg", "reference-transaction", "post-commit", "pre-push"]) {
		writeFileSync(join(hooks, name), "#!/bin/sh\necho no >&2\nexit 1\n");
		chmodSync(join(hooks, name), 0o755);
	}
	for (const [key, value] of Object.entries({
		"commit.gpgSign": "true",
		"gpg.program": "/bin/false",
		"user.useConfigOnly": "true",
		"core.autocrlf": "true",
	}))
		sh(root, "config", key, value);
	writeFileSync(join(root, "a.txt"), "changed\n");
	writeFileSync(join(root, "new.txt"), "new\n");
	const index = join(root, ".git", "index");
	const look = () => [
		sh(root, "rev-parse", "HEAD"),
		sh(root, "--no-optional-locks", "status", "--porcelain"),
		statSync(index).mtimeMs,
		readFileSync(index, "hex"),
	];
	const before = look();
	const log = await open(root);
	await log.append([fact("one"), fact("two")]);
	expect(look()).toEqual(before);
	expect(claims(await log.events()).sort()).toEqual(["one", "two"]);
	expect(sh(root, "for-each-ref", "--format=%(refname)")).toBe(`${REF}\nrefs/heads/main`);
});

test("all worktrees share one log, also before the first commit and with sha256", async () => {
	const root = repo();
	const linked = join(temp(), "linked");
	sh(root, "worktree", "add", "-q", linked);
	mkdirSync(join(linked, "deep"));
	const [one, two] = [await open(root), await open(join(linked, "deep"))];
	await one.append([fact("from the first")]);
	await two.append([fact("from the second")]);
	expect(claims(await one.events())).toEqual(claims(await two.events()));
	expect(await one.events()).toHaveLength(2);

	const fresh = temp();
	sh(fresh, "init", "-q", "--object-format=sha256");
	const log = await open(fresh);
	await log.append([fact("one")]);
	await log.append([fact("two", { on: "2026-07-15T10:00:00.000Z" })]);
	rmSync(join(fresh, ".git", "crosstie"), { recursive: true });
	expect(claims(await (await open(fresh)).events())).toEqual(["one", "two"]);
});

test("processes that write at once lose nothing", async () => {
	const root = repo();
	const log = await open(root);
	const names = ["a", "b", "c", "d"];
	await Promise.all([
		...names.map((name) => child(root, name, "12")),
		...Array.from({ length: 12 }, (_, i) => log.append([fact(`here ${i}`)])),
	]);
	const expected = [...names, "here"].flatMap((name) => Array.from({ length: 12 }, (_, i) => `${name} ${i}`));
	expect(claims(await log.events()).sort()).toEqual(expected.sort());
	// And the log itself has them, not only the index.
	rmSync(join(root, ".git", "crosstie"), { recursive: true });
	expect(await (await open(root)).events()).toHaveLength(expected.length);
}, 60_000);

test("bad events are refused when written", async () => {
	const log = await open(repo());
	const tie = { path: "src/a.ts", hash: "x" };
	const bad: [object, string][] = [
		[{ claim: "" }, "claim"],
		[{ claim: "x".repeat(241) }, "claim"],
		[{ claim: "two\nlines" }, "claim"],
		[{ kind: "idea" }, "kind"],
		[{ at: "--output=x" }, "at"],
		[{ at: "HEAD" }, "at"],
		[{ on: "yesterday" }, "on"],
		[{ by: { agent: "x", trust: "root" } }, "by"],
		[{ from: ["../x"] }, "from"],
		...["../etc/passwd", "/etc/passwd", "a/../../b", ".git/config", "a//b", "C:\\x", "..\\x", ""].map(
			(path): [object, string] => [{ ties: [{ ...tie, path }] }, "ties"],
		),
		[{ ties: [{ ...tie, lines: [5, 2] }] }, "ties"],
	];
	for (const [more, field] of bad) {
		await expect(log.append([fact("fine", more)]), JSON.stringify(more)).rejects.toThrow(`bad ${field}`);
	}
	expect(await log.tip()).toBeNull();
	await log.append([
		fact("fine", {
			ties: [
				{ ...tie, lines: [2, 5] },
				{ path: "a..b/[x]*.ts", hash: "y" },
			],
		}),
	]);
});

test("damaged lines are skipped and reported, unknown events kept, and neither is lost by an append", async () => {
	const root = repo();
	const good = fact("good");
	const file = "2026-07/14/a.jsonl";
	const on = "2026-07-14T10:00:00.000Z";
	const future = line({ t: "vote", on, by: { agent: "x", trust: "agent" }, extra: { deep: [1] } });
	const forged = JSON.stringify({ ...good, claim: "forged", id: idOf(good) });
	const outside = line(fact("escape", { ties: [{ path: "../../x", hash: "h" }] }));
	plant(root, {
		[file]: [line(good), "{cut off", forged, outside, "null", future, ""].join("\n"),
		"readme.md": "hello",
		"2026-07/14/a.jsonl.orig": line(fact("wrong file")),
	});
	const log = await open(root);
	expect(claims(await log.events())).toEqual(["good"]);
	expect((await log.damaged()).map(({ path, reason }) => [path, reason]).sort()).toEqual([
		[file, "bad ties"],
		[file, "not JSON"],
		[file, "not an event"],
		[file, "the id doesn't match the content"],
	]);
	// Every file gets a line, so the planted one is written again too.
	await log.append(Array.from({ length: 200 }, (_, i) => fact(`more ${i}`)));
	const after = sh(root, "show", `${REF}:${file}`).split("\n");
	for (const old of ["{cut off", forged, outside, "null", future]) expect(after).toContain(old);
	expect(sh(root, "show", `${REF}:readme.md`)).toBe("hello");
	expect(await log.events()).toHaveLength(201);
});

test("the index comes back when it is missing, damaged, old, or the ref was replaced", async () => {
	const root = repo();
	const path = join(root, ".git", "crosstie", "index.db");
	const first = await open(root);
	await first.append([fact("one"), fact("two")]);
	first.close();
	for (const end of ["-wal", "-shm"]) rmSync(path + end, { force: true });
	writeFileSync(path, "this is not a database, it only has its name".repeat(100));
	const second = await open(root);
	expect(await second.events()).toHaveLength(2);

	second.db.exec("PRAGMA user_version = 999; CREATE VIRTUAL TABLE other USING fts5 (x); DELETE FROM events");
	second.close();
	const third = await open(root);
	expect(await third.events()).toHaveLength(2);

	plant(root, { "2026-07/14/a.jsonl": line(fact("another log")) });
	expect(claims(await third.events())).toEqual(["another log"]);
	sh(root, "update-ref", "-d", REF);
	expect(await third.events()).toEqual([]);
	await third.append([fact("again")]);
	expect(claims(await third.events())).toEqual(["again"]);
});

test("sync joins two logs that grew apart, and both end up the same", async () => {
	const remote = temp();
	sh(remote, "init", "-q", "--bare");
	const [here, there] = [repo(), repo()];
	for (const root of [here, there]) sh(root, "remote", "add", "origin", remote);
	const [a, b] = [await open(here), await open(there)];

	expect(await a.sync()).toEqual({ sent: 0, got: 0 });
	await a.append([fact("a1"), fact("both")]);
	expect(await a.sync()).toEqual({ sent: 2, got: 0 });
	expect(await b.sync()).toEqual({ sent: 0, got: 2 });
	const many = (name: string) => Array.from({ length: 60 }, (_, i) => fact(`${name} ${i}`));
	await a.append(many("a"));
	await b.append([...many("b"), fact("both")]);
	expect(await a.sync()).toEqual({ sent: 60, got: 0 });
	expect(await b.sync()).toEqual({ sent: 60, got: 60 });
	expect(await a.sync("origin")).toEqual({ sent: 0, got: 60 });
	expect(await a.sync()).toEqual({ sent: 0, got: 0 });
	expect(await a.events()).toEqual(await b.events());
	expect(await a.events()).toHaveLength(122);
	expect(treeOf(here)).toBe(treeOf(there));
	expect(treeOf(remote)).toBe(treeOf(here));
	expect(sh(here, "for-each-ref", "--format=%(refname)")).toBe(`${REF}\nrefs/heads/main`);
});

test("clones that sync at the same moment all get through", async () => {
	const remote = temp();
	sh(remote, "init", "-q", "--bare");
	const logs = await Promise.all(
		["a", "b", "c", "d"].map(async (name) => {
			const log = await open(repo());
			await log.append([fact(name), fact(`${name}${name}`)]);
			return log;
		}),
	);
	const results = await Promise.all(logs.map((log) => log.sync(remote)));
	expect(results.every(({ sent }) => sent >= 2)).toBe(true);
	await logs[0]!.sync(remote);
	expect(await logs[0]!.events()).toHaveLength(8);
}, 30_000);

test("a remote that dropped events doesn't take them from us", async () => {
	const remote = temp();
	sh(remote, "init", "-q", "--bare");
	const root = repo();
	const log = await open(root);
	await log.append([fact("keep me")]);
	await log.sync(remote);
	// A commit on top of the shared history, with another event in place of ours.
	plant(remote, { "2026-07/14/a.jsonl": line(fact("instead")) }, "refs/heads/tmp");
	const tree = sh(remote, "rev-parse", "refs/heads/tmp^{tree}");
	sh(remote, "update-ref", REF, sh(remote, "commit-tree", "-p", REF, "-m", "x", tree));
	expect(await log.sync(remote)).toEqual({ sent: 1, got: 1 });
	expect(claims(await log.events()).sort()).toEqual(["instead", "keep me"]);
	expect(treeOf(remote)).toBe(treeOf(root));
});

test("sync says why it can't", async () => {
	const root = repo();
	const log = await open(root);
	await log.append([fact("one")]);
	await expect(log.sync()).rejects.toThrow("no remote");
	await expect(log.sync("--upload-pack=touch x")).rejects.toThrow("name or address");
	await expect(log.sync(join(root, "nowhere"))).rejects.toThrow("does not appear to be a git repository");
	const remote = temp();
	sh(remote, "init", "-q", "--bare");
	writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\necho not today >&2\nexit 1\n");
	chmodSync(join(remote, "hooks", "pre-receive"), 0o755);
	await expect(log.sync(remote)).rejects.toThrow("not today");
	sh(root, "remote", "add", "one", remote);
	sh(root, "remote", "add", "two", remote);
	await expect(log.sync()).rejects.toThrow("one, two");
});

test("watch tells about events from here and from another process, and then stops", async () => {
	const root = repo();
	const log = await open(root);
	let told = 0;
	const stop = log.watch(() => told++);
	await log.append([fact("mine")]);
	await expect.poll(() => told).toBe(1);
	await child(root, "other", "1");
	await expect.poll(() => told, { timeout: 5000 }).toBe(2);
	expect(claims(await log.events()).sort()).toEqual(["mine", "other 0"]);
	stop();
	await log.append([fact("unseen")]);
	expect(told).toBe(2);
}, 20_000);

test("a lock that is held for a moment only delays an append", async () => {
	const root = repo();
	const log = await open(root);
	await log.append([fact("one")]);
	const lock = join(root, ".git", `${REF}.lock`);
	writeFileSync(lock, "");
	setTimeout(() => rmSync(lock), 300);
	await log.append([fact("two")]);
	expect(await log.events()).toHaveLength(2);
});

test("appends stay cheap with 50,000 events, all on one day or spread over a year", async () => {
	const root = repo();
	const log = await open(root);
	const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + (i % 365), 9)).toISOString();
	const events: NewEvent[] = Array.from({ length: 50_000 }, (_, i) =>
		fact(`Event ${i}`, { why: "w".repeat(200), on: i % 2 ? "2026-07-14T10:00:00.000Z" : day(i) }),
	);
	const time = async (work: () => Promise<unknown>) => {
		const start = performance.now();
		await work();
		return Math.round(performance.now() - start);
	};
	const times: Record<string, number> = { import: await time(() => log.append(events)) };
	times.crowded = await time(() => log.append([fact("One more")]));
	times.usual = await time(() => log.append([fact("And one", { on: "2026-12-30T10:00:00.000Z" })]));
	times.firstRead = await time(() => log.events());
	times.nextRead = await time(() => log.events());
	rmSync(join(root, ".git", "crosstie"), { recursive: true });
	let again: Log | undefined;
	times.rebuild = await time(async () => {
		again = await open(root);
	});
	expect(await again!.events()).toHaveLength(50_002);
	// Far above what it takes, for a busy machine: this catches an append that rewrites everything.
	expect(times.usual).toBeLessThan(1500);
	expect(times.crowded).toBeLessThan(3000);
}, 120_000);
