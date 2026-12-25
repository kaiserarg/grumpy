import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { Commits } from "../src/commits.ts";
import { Git } from "../src/git.ts";
import { open } from "../src/index.ts";
import { by, repo, sh, temp } from "./repo.ts";

/** Many commits, each on one to three earlier ones, the same on every run. */
function tangle(count: number): string {
	const root = temp();
	sh(root, "init", "-q", "-b", "main");
	let seed = 7;
	const dice = (most: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % most;
	};
	const lines: string[] = [];
	for (let n = 1; n <= count; n++) {
		const parents = new Set<number>();
		// Close by, so that branches live next to each other for a while.
		for (let i = dice(3) + 1; i > 0 && n > 1; i--) parents.add(Math.max(1, n - 1 - dice(8)));
		const [first, ...more] = parents;
		lines.push(`commit refs/heads/b${n % 5}`, `mark :${n}`, `committer A <a@b> ${1e9 + dice(1000)} +0000`);
		lines.push("data 0", ...(first ? [`from :${first}`] : []), ...more.map((mark) => `merge :${mark}`), "");
	}
	lines.push(`reset refs/heads/main`, `from :${count}`, "");
	execFileSync("git", ["fast-import", "--quiet", "--force"], { cwd: root, input: lines.join("\n") });
	return root;
}

async function commitsOf(root: string) {
	const git = await Git.open(root);
	const commits = new Commits(git);
	onTestFinished(() => {
		commits.close();
		git.close();
	});
	return { git, commits };
}

test("histories in git's own order, whatever was known before, and again from disk", async () => {
	const root = tangle(300);
	const all = sh(root, "rev-list", "main").split("\n");
	expect(all.length).toBeGreaterThan(100);
	const { commits } = await commitsOf(root);
	const graph = commits.graph("");
	const check = async (one: typeof graph, commit: string) => {
		await one.know([commit]);
		const mine = one.history(commit).map((at) => one.ids[at]);
		expect(mine).toEqual(sh(root, "rev-list", "--topo-order", commit).split("\n"));
	};
	for (const at of [90, 40, 70, 15, 0]) await check(graph, all[at]!);
	const { commits: later } = await commitsOf(root);
	const again = later.graph("");
	expect(again.ids).toEqual(graph.ids);
	await check(again, all[60]!);
});

test("two that write the graph at once, and commits that git has thrown away", async () => {
	const root = tangle(40);
	const [one, other] = [(await commitsOf(root)).commits.graph(""), (await commitsOf(root)).commits.graph("")];
	const all = sh(root, "rev-list", "--topo-order", "main").split("\n");
	await one.know([all[20]!]);
	await other.know([all[30]!]);
	await other.know([all[0]!]);
	sh(root, "commit", "-q", "--allow-empty", "-m", "Soon gone");
	const gone = sh(root, "rev-parse", "HEAD");
	await one.know([gone]);
	sh(root, "reset", "-q", "--soft", "HEAD~1");
	sh(root, "reflog", "expire", "--expire=now", "--all");
	sh(root, "prune", "--expire=now");
	sh(root, "commit", "-q", "--allow-empty", "-m", "Next");
	const next = sh(root, "rev-parse", "HEAD");
	const third = (await commitsOf(root)).commits.graph("");
	await third.know([next]);
	expect(third.history(next).map((at) => third.ids[at])).toEqual([next, ...all]);
});

test("a commit that git replaced has the history that git shows", async () => {
	const root = repo({ "a.txt": "1\n" });
	for (const n of [2, 3]) sh(root, "commit", "-q", "--allow-empty", "-m", `${n}`);
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const { piece } = await memory.remember({ kind: "fact", claim: "The build takes a minute", by });
	expect((await memory.standing())[0]!.state).toBe("holds");
	// From here on the history starts at the second commit.
	const [third, second] = sh(root, "rev-list", "HEAD").split("\n") as [string, string];
	sh(root, "replace", "--graft", second);
	const start = sh(root, "rev-list", "--max-parents=0", "HEAD");
	expect(start).toBe(second);
	const again = await open(root);
	onTestFinished(() => again.close());
	expect((await again.show(piece.id, third))!.state).toBe("holds");
	expect(sh(root, "rev-list", "--count", "HEAD")).toBe("2");
});

test("a file is followed through every name it had, and what was found out is asked again on a new commit", async () => {
	const body = (n: number) =>
		Array.from({ length: 12 }, (_, i) => `export const part${i} = ${i < n ? i * 7 : i};\n`).join("");
	const root = repo({ "one.ts": body(0) });
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const learn = async (claim: string, tie: string) =>
		(await memory.remember({ kind: "decision", claim, ties: [tie], by })).piece.id;
	const steady = await learn("The last part is the one that callers see", "one.ts#part11");
	const early = await learn("The second part is kept small on purpose", "one.ts#part1");
	const save = (from: string, to: string, text: string) => {
		sh(root, "mv", from, to);
		writeFileSync(join(root, to), text);
		sh(root, "commit", "-qam", `${from} is ${to}`);
	};
	// Little changes each time. From the first to the last it is hardly the same file.
	save("one.ts", "two.ts", body(4));
	save("two.ts", "three.ts", body(8));
	save("three.ts", "four.ts", body(11));
	const state = async (id: string, at?: string) => (await memory.show(id, at))!;
	expect((await state(steady)).state).toBe("holds");
	expect(await state(early)).toMatchObject({ state: "check", because: expect.stringContaining("changed") });
	const second = await open(root);
	onTestFinished(() => second.close());
	expect((await second.show(steady))!.state).toBe("holds");

	writeFileSync(join(root, "four.ts"), body(12));
	expect((await state(steady)).state).toBe("check");
	sh(root, "commit", "-qam", "The last one too");
	expect((await state(steady)).state).toBe("check");
	expect((await state(steady, "HEAD~1")).state).toBe("holds");
	sh(root, "rm", "-q", "four.ts");
	expect((await state(steady)).state).toBe("check");
});

test("work that isn't committed counts, also where the commit's answer is known", async () => {
	const long = "export function price(count: number) {\n\tconst base = 100;\n\treturn base * count + 7;\n}\n";
	const root = repo({ "a.ts": `export const x = 1;\n${long}` });
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const { piece } = await memory.remember({
		...{ kind: "decision", claim: "The price has a fixed part", ties: ["a.ts#price"], by },
	});
	const state = async () => (await memory.show(piece.id))!.state;
	writeFileSync(join(root, "a.ts"), "export const x = 1;\n");
	sh(root, "commit", "-qam", "No price");
	expect(await state()).toBe("check");
	writeFileSync(join(root, "notes.md"), "Something else\n");
	expect(await state()).toBe("check");
	writeFileSync(join(root, "b.ts"), long);
	expect(await state()).toBe("holds");
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "Price is back");
	expect(await state()).toBe("holds");
	writeFileSync(join(root, "b.ts"), long.replace("100", "200"));
	expect(await state()).toBe("check");
	sh(root, "checkout", "-q", "b.ts");
	expect(await state()).toBe("holds");
});

test("a piece whose code went elsewhere holds, and says where it is now", async () => {
	const long = "export function price(count: number) {\n\tconst base = 100;\n\treturn base * count + 7;\n}\n";
	const root = repo({ "a.ts": `export const x = 1;\n${long}` });
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const claim = "price in a.ts has a fixed part";
	const { piece } = await memory.remember({ kind: "decision", claim, ties: ["a.ts#price"], by });
	const told = async (at?: string) => (await memory.recall({ query: "price", ...(at && { at }) })).text;
	expect(await told()).not.toContain("now in");
	sh(root, "mv", "a.ts", "b.ts");
	sh(root, "commit", "-qm", "Another name");
	expect(await told()).toContain(`${claim}. (now in b.ts#price)`);
	writeFileSync(join(root, "b.ts"), "export const x = 1;\n");
	writeFileSync(join(root, "c.ts"), long);
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "Its own file");
	expect(await memory.show(piece.id)).toMatchObject({ state: "holds", now: ["c.ts#price"] });
	expect(await told()).toContain("now in c.ts#price");
	expect(await told("HEAD~2")).not.toContain("now in");
	writeFileSync(join(root, "c.ts"), long.replace("100", "200"));
	expect(await told()).toContain("check");
	expect(await told()).not.toContain("now in");
});
