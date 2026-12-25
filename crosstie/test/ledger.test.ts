import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { canonical, idOf, type NewEvent } from "../src/events.ts";
import { Git } from "../src/git.ts";
import { home, Ledger, projects } from "../src/ledger.ts";
import type { Event } from "../src/types.ts";
import { fact, repo, sh, temp } from "./repo.ts";

async function open(root: string | null, project?: string) {
	const git = root === null ? null : await Git.open(root);
	const ledger = await Ledger.open(git, project);
	onTestFinished(() => {
		ledger.close();
		git?.close();
	});
	return ledger;
}
const claims = (events: readonly Event[]) =>
	events.map((event) => (event.t === "piece" ? event.claim : event.t));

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

test("an id depends on the content, not on the order of its fields, an id it already has, or its repository", () => {
	const event = fact("Port is 8787");
	const turned = Object.fromEntries(Object.entries(event).reverse());
	expect(idOf(turned)).toBe(idOf(event));
	expect(idOf({ ...event, id: "x", why: undefined, repo: "github.com/a/b" })).toBe(idOf(event));
	expect(idOf(event)).toMatch(/^[a-z2-7]{26}$/);
	// Fixed for good: another answer here means that everything written so far stops matching.
	expect(idOf({ b: [1, "é"], a: { d: null, c: true } })).toBe("3nwbshu7eevgwz3mnwr6bvdrxr");
	expect(canonical({ b: [1, undefined], a: "\ud800\n" })).toBe('{"a":"\\ud800\\n","b":[1,null]}');
});

test("what is appended is read back, in order, once, and git isn't touched", async () => {
	const root = repo();
	const before = sh(root, "for-each-ref");
	const ledger = await open(root);
	expect(await ledger.events()).toEqual([]);
	// Looking at a project doesn't make one.
	expect(projects().some(({ repos }) => repos.some(({ path }) => path === root))).toBe(false);
	await ledger.append([fact("late", { on: "2026-08-01T00:00:00.000Z" })]);
	await ledger.append([fact("early"), fact("early")]);
	await ledger.append([fact("early")]);
	expect(claims(await ledger.events())).toEqual(["early", "late"]);
	expect(sh(root, "for-each-ref")).toBe(before);
	expect(statSync(home()).mode & 0o077).toBe(0);
});

test("bad events are refused when written", async () => {
	const ledger = await open(repo());
	const tie = { path: "src/a.ts", hash: "x" };
	const bad: [object, string][] = [
		[{ claim: "" }, "claim"],
		[{ claim: "x".repeat(241) }, "claim"],
		[{ claim: "two\nlines" }, "claim"],
		[{ kind: "idea" }, "kind"],
		[{ at: "--output=x" }, "at"],
		[{ on: "yesterday" }, "on"],
		[{ by: { agent: "x", trust: "root" } }, "by"],
		[{ by: { agent: "x", trust: "agent", role: "boss" } }, "by"],
		[{ from: ["../x"] }, "from"],
		[{ scope: "world" }, "scope"],
		[{ scope: "project", at: "a".repeat(40) }, "scope"],
		[{ against: ["two\nlines"] }, "against"],
		...["../etc/passwd", "/etc/passwd", "a/../../b", ".git/config", "a//b", "C:\\x", "..\\x", ""].map(
			(path): [object, string] => [{ ties: [{ ...tie, path }] }, "ties"],
		),
		[{ ties: [{ ...tie, lines: [5, 2] }] }, "ties"],
	];
	for (const [more, field] of bad)
		await expect(ledger.append([fact("fine", more)]), JSON.stringify(more)).rejects.toThrow(`bad ${field}`);
	expect(await ledger.events()).toEqual([]);
});

test("processes that write at once lose nothing", async () => {
	const root = repo();
	const ledger = await open(root);
	const names = ["a", "b", "c", "d"];
	await Promise.all([
		...names.map((name) => child(root, name, "12")),
		...Array.from({ length: 12 }, (_, i) => ledger.append([fact(`here ${i}`)])),
	]);
	const expected = [...names, "here"].flatMap((name) => Array.from({ length: 12 }, (_, i) => `${name} ${i}`));
	expect(claims(await ledger.events()).sort()).toEqual(expected.sort());
});

test("a subject is settled only by someone who has read the last answer", async () => {
	const [a, b] = [await open(null, "Race"), await open(null, "race")];
	const answer = (claim: string) => fact(claim, { scope: "project", slot: "pricing.trial", value: claim });
	await a.append([fact("something")]);
	await a.events();
	await b.events();
	const [mine, theirs] = [a.seen, b.seen];
	expect(await a.append([answer("14 days")], { slot: "pricing.trial", since: mine })).toHaveLength(1);
	expect(await b.append([answer("7 days")], { slot: "pricing.trial", since: theirs })).toBeNull();
	expect(claims(await b.events())).toEqual(expect.not.arrayContaining(["7 days"]));
	// Other subjects aren't in the way.
	expect(await b.append([answer("x")], { slot: "pricing.other", since: theirs })).toHaveLength(1);
});

test("clones and worktrees are one repository, folders of the same name are two projects", async () => {
	const [one, two, three] = [repo(), repo(), repo()];
	sh(one, "remote", "add", "origin", "git@example.com:team/shop.git");
	sh(two, "remote", "add", "origin", "https://someone:secret@example.com/team/shop");
	sh(three, "remote", "add", "origin", "https://example.com/other/shop.git");
	await (await open(one)).append([fact("from the first")]);
	const second = await open(two);
	expect(claims(await second.events())).toEqual(["from the first"]);
	expect(second.repo!.id).toBe("example.com/team/shop");
	const linked = join(temp(), "linked");
	sh(one, "worktree", "add", "-q", linked);
	expect(claims(await (await open(linked)).events())).toEqual(["from the first"]);
	const other = await open(three);
	expect(await other.events()).toEqual([]);
	await other.append([fact("elsewhere")]);
	expect([second.project, other.project]).toEqual(["shop", "shop-2"]);
});

test("two folders of one name that are opened before either writes stay two projects", async () => {
	const roots = [join(temp(), "web"), join(temp(), "web")];
	for (const root of roots) {
		mkdirSync(root);
		sh(root, "init", "-q");
	}
	const [one, two] = [await open(roots[0]!), await open(roots[1]!)];
	await one!.append([fact("The first is blue.")]);
	await two!.append([fact("The second is red.")]);
	expect(claims(await one!.events())).toEqual(["The first is blue."]);
	expect(claims(await two!.events())).toEqual(["The second is red."]);
	expect(two!.repos()).toHaveLength(1);
	expect(two!.project).not.toBe(one!.project);
});

test("a repository keeps its memory when it gets a remote, and clones made after that share it", async () => {
	const root = repo();
	await (await open(root)).append([fact("before")]);
	sh(root, "remote", "add", "origin", "https://example.com/late/one.git");
	expect(claims(await (await open(root)).events())).toEqual(["before"]);
	const clone = repo();
	sh(clone, "remote", "add", "origin", "https://example.com/late/one");
	expect(claims(await (await open(clone)).events())).toEqual(["before"]);
});

test("a repository without a remote is known after its folder was moved", async () => {
	const root = repo();
	await (await open(root)).append([fact("before")]);
	renameSync(root, `${root}-moved`);
	onTestFinished(() => rmSync(`${root}-moved`, { recursive: true, force: true }));
	const moved = await open(`${root}-moved`);
	expect(claims(await moved.events())).toEqual(["before"]);
	expect(moved.repos()).toMatchObject([{ path: `${root}-moved` }]);
});

test("a repository moves to another project, with what is known about it", async () => {
	const root = repo();
	const [team, code] = [await open(null, "Team"), await open(root)];
	const wide = fact("everywhere", { scope: "project" });
	await team.append([fact("decided", { scope: "project" })]);
	await code.append([fact("in the code", { repo: code.repo!.id } as object), wide]);
	expect(claims(await team.events())).toEqual(["decided"]);
	const old = code.project;
	code.join("team");
	for (const ledger of [team, code, await open(root)])
		expect(claims(await ledger.events()).sort()).toEqual(["decided", "everywhere", "in the code"]);
	expect(code.project).toBe("Team");
	expect(projects().map(({ name }) => name)).not.toContain(old);
});

test("what an older Crosstie kept in git is taken over, also what comes later", async () => {
	const root = repo();
	const line = (event: object) => canonical({ ...event, id: idOf(event) });
	const plant = (lines: string[]) => {
		const source = join(temp(), "f");
		writeFileSync(source, lines.join("\n"));
		const oid = sh(root, "hash-object", "-w", source);
		process.env.GIT_INDEX_FILE = join(temp(), "index");
		try {
			sh(root, "update-index", "--add", "--cacheinfo", `100644,${oid},2026-07/14/a.jsonl`);
			sh(root, "update-ref", "refs/crosstie/log", sh(root, "commit-tree", "-m", "x", sh(root, "write-tree")));
		} finally {
			delete process.env.GIT_INDEX_FILE;
		}
	};
	const good = fact("good");
	const forged = JSON.stringify({ ...good, claim: "forged", id: idOf(good) });
	plant([line(good), "{cut off", forged, line(fact("escape", { ties: [{ path: "../../x", hash: "h" }] }))]);
	const ledger = await open(root);
	const [event] = await ledger.events();
	expect(event).toMatchObject({ claim: "good", id: idOf(good), repo: ledger.repo!.id });
	expect(await ledger.events()).toHaveLength(1);
	plant([line(good), line(fact("newer"))]);
	expect(claims(await (await open(root)).events()).sort()).toEqual(["good", "newer"]);
});

test("a copy goes to another machine and back without doubling anything", async () => {
	const from = await open(null, "Here");
	await from.append([fact("one", { scope: "project" }), fact("two", { repo: "example.com/x" } as object)]);
	const to = await open(null, "There");
	const copy = await from.lines();
	expect(to.import([...copy, "", "nonsense"])).toMatchObject({ got: 2, damaged: [{ reason: "not JSON" }] });
	expect(to.import(copy)).toMatchObject({ got: 0 });
	expect(await to.events()).toEqual(await from.events());
});

test("watch tells about events from here and from another process, and then stops", async () => {
	const root = repo();
	const ledger = await open(root);
	let told = 0;
	const stop = ledger.watch(() => told++);
	await ledger.append([fact("mine")]);
	await expect.poll(() => told).toBe(1);
	await child(root, "other", "1");
	await expect.poll(() => told, { timeout: 5000 }).toBe(2);
	expect(claims(await ledger.events()).sort()).toEqual(["mine", "other 0"]);
	stop();
	await ledger.append([fact("unseen")]);
	expect(told).toBe(2);
});

test("appends stay cheap with 50,000 events", async () => {
	const ledger = await open(null, "Big");
	const events: NewEvent[] = Array.from({ length: 50_000 }, (_, i) =>
		fact(`Event ${i}`, { why: "w".repeat(200) }),
	);
	await ledger.append(events);
	await ledger.events();
	const start = performance.now();
	await ledger.append([fact("One more")]);
	expect(await ledger.events()).toHaveLength(50_001);
	// Far above what it takes, for a busy machine: this catches reading everything again.
	expect(performance.now() - start).toBeLessThan(1500);
});
