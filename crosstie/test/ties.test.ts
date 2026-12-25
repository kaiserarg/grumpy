import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openTies, type Ties } from "../src/ties.ts";
import type { Tie, TieInput } from "../src/types.ts";
import { repo, sh, temp } from "./repo.ts";

const open: Ties[] = [];
afterEach(() => {
	for (const ties of open.splice(0)) ties.close();
});

const SERVER = `import { serve } from "x";

export const port = 8787;

export function start(host: string) {
	// Says when it is up.
	return serve(host, port);
}

export class Pool {
	size = 4;
	take() {
		return this.size--;
	}
}
`;

function project(files: Record<string, string | Buffer> = { "src/server.ts": SERVER }) {
	const root = repo({});
	const write = (path: string, text: string | Buffer) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	};
	const commit = () => {
		sh(root, "add", "-A");
		sh(root, "commit", "-q", "--allow-empty", "-m", "Next");
		return sh(root, "rev-parse", "HEAD");
	};
	for (const [path, text] of Object.entries(files)) write(path, text);
	const ties = openTies(root);
	open.push(ties);
	const first = commit();
	const state = async (tie: Tie, at?: string, from = first) => (await ties.check([{ tie, from }], at))[0]!;
	return {
		root,
		write,
		commit,
		ties,
		first,
		state,
		read: (path: string) => readFileSync(join(root, path), "utf8"),
	};
}

describe("writing a tie", () => {
	test("a file, a symbol, lines, and what people write instead", async () => {
		const { ties, root, first } = project();
		const whole = await ties.tie("src/server.ts");
		expect(whole).toEqual({ path: "src/server.ts", hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
		const take = await ties.tie("src/server.ts#Pool.take");
		expect(take).toMatchObject({ path: "src/server.ts", symbol: "Pool.take" });
		const same: TieInput[] = [
			"./src/server.ts#take",
			"src/server.ts#Pool::take()",
			{ path: join(root, "src/server.ts"), symbol: "take" },
		];
		for (const input of same) expect(await ties.tie(input)).toEqual(take);
		expect(await ties.tie("src/server.ts#take", first)).toEqual(take);
		const lines = await ties.tie("src/server.ts:5-8");
		expect(lines).toMatchObject({ lines: [5, 8] });
		expect(await ties.tie("src/server.ts#L5-L8")).toEqual(lines);
		expect((await ties.tie("src/server.ts:3")).lines).toEqual([3, 3]);
	});

	test("what can't be found is said at once, with what to write instead", async () => {
		const { ties, write } = project({
			"src/server.ts": SERVER,
			"a.ts": "class A { go() {} }\nclass B { go() {} }",
			"notes.txt": "hello\n\n",
			".gitignore": "secret.ts",
			"pic.png": Buffer.from([1, 0, 2]),
		});
		write("secret.ts", "const a = 1");
		const says = (input: TieInput, message: string | RegExp, at?: string) =>
			expect(ties.tie(input, at)).rejects.toThrow(message);
		await says("src/server.ts#prot", "Did you mean port?");
		await says("src/server.ts#nothingLikeIt", "It has port, start, Pool. Tie to lines (src/server.ts:10-20)");
		await says("a.ts#go", "a.ts has 2 symbols called go: a.ts#A.go, a.ts#B.go");
		await says("a.ts#", 'no name after the "#"');
		await says("server.ts", "Did you mean src/server.ts?");
		await says("src/sevrer.ts#port", "Did you mean src/server.ts?");
		await says("src", "src is a folder");
		await says("src/server.ts:90-95", "has 15 lines in the working tree");
		await says("src/server.ts:9-3", "is not a range of lines");
		await says("notes.txt:2", "is empty");
		await says("notes.txt#hello", "can't find symbols in notes.txt");
		await says("pic.png:1", "isn't text");
		await says("secret.ts", "ignored by git");
		await says("../outside.ts", "not a file in this repository");
		await says(".git/config", "not a file in this repository");
		await says("src/server.ts", "no commit nope", "nope");
		await says({ path: "a.ts", symbol: "A", lines: [1, 2] }, "not to both");
		await expect(openTies(temp()).tie("a.ts")).rejects.toThrow("not a git repository");
	});

	test("names with spaces, # and : in them", async () => {
		const { ties, state } = project({
			"my docs/read me.md": "# A\n## Where it lives\nhere\n",
			"c#/x.cs": "class X { void Go() {} }",
			"at:10": "one\n",
			"ünï/日本.py": "def é(): pass",
			"p.js": "class C { #count = 1 }",
		});
		for (const input of [
			"my docs/read me.md#where-it-lives",
			"c#/x.cs#X.Go",
			"at:10",
			"ünï/日本.py#é",
			"p.js#C.#count",
		]) {
			const tie = await ties.tie(input);
			expect(await state(tie, "HEAD"), input).toMatchObject({ state: "same" });
			expect(await state(tie), input).toMatchObject({ state: "same" });
		}
	});
});

describe("checking a tie", () => {
	test("only what it covers can change it", async () => {
		const { ties, write, commit, state } = project();
		const [port, start, take, whole] = await Promise.all(
			["#port", "#start", "#Pool.take", ""].map((part) => ties.tie(`src/server.ts${part}`)),
		);
		write("src/server.ts", SERVER.replace("8787", "9000"));
		for (const at of [undefined, "later"]) {
			const now = at && commit();
			expect(await state(port!, now)).toMatchObject({
				state: "changed",
				path: "src/server.ts",
				lines: [3, 3],
			});
			expect(await state(start!, now)).toMatchObject({ state: "same" });
			expect(await state(take!, now)).toMatchObject({ state: "same" });
			expect(await state(whole!, now)).toMatchObject({ state: "changed" });
		}
		// The old commit still has what it had.
		expect(await state(port!, "HEAD~1")).toMatchObject({ state: "same" });
	});

	test("a comment counts, a formatter doesn't", async () => {
		const { ties, write, state } = project();
		const start = await ties.tie("src/server.ts#start");
		const whole = await ties.tie("src/server.ts");
		write(
			"src/server.ts",
			SERVER.replaceAll("\t", "  ")
				.replace("(host, port)", "(\n    host,\n    port,\n  )")
				.replaceAll("\n", "\r\n"),
		);
		expect((await state(start)).state).toBe("same");
		expect((await state(whole)).state).toBe("same");
		write("src/server.ts", SERVER.replace("when it is up", "nothing"));
		expect((await state(start)).state).toBe("changed");
	});

	test("other quotes are a formatter's work, unless something in them differs", async () => {
		const { ties, write, state } = project({
			"a.js": "const a = 'x';\nconst b = 'it';\n",
			"b.py": "def f():\n    return b'x'\n",
			"c.c": "int f() { return 'a'; }",
		});
		const names = ["a.js#a", "a.js", "b.py#f", "c.c#f"];
		const [a, whole, f, c] = await Promise.all(names.map((name) => ties.tie(name)));
		write("a.js", 'const a = "x";\nconst b = "it";\n');
		write("b.py", 'def f():\n    return b"x"\n');
		write("c.c", 'int f() { return "a"; }');
		for (const tie of [a!, whole!, f!]) expect(await state(tie), tie.path).toMatchObject({ state: "same" });
		expect((await state(c!)).state).toBe("changed");
		write("a.js", 'const a = "x ";\nconst b = "it";\n');
		expect((await state(a!)).state).toBe("changed");
		// As it was hashed before quotes stopped to count: port = '1'.
		write("d.js", "const port = '1'\n");
		const hash = createHash("sha256").update("const port='1'").digest("hex");
		expect((await state({ path: "d.js", symbol: "port", hash })).state).toBe("same");
		write("d.js", "const port = '2'\n");
		expect((await state({ path: "d.js", symbol: "port", hash })).state).toBe("changed");
	});

	test("moving within a file, renaming the file, and both with an edit elsewhere in it", async () => {
		const { ties, write, commit, state, root } = project();
		const start = await ties.tie("src/server.ts#start");
		const whole = await ties.tie("src/server.ts");
		const lines = await ties.tie("src/server.ts:10-15");
		const from = SERVER.indexOf("export function");
		const to = SERVER.indexOf("export class");
		const turned = SERVER.slice(0, from) + SERVER.slice(to) + SERVER.slice(from, to);
		write("src/server.ts", turned);
		expect(await state(start)).toMatchObject({ state: "same", lines: [11, 14] });
		expect(await state(lines)).toMatchObject({ state: "same", lines: [5, 10] });

		sh(root, "checkout", "-q", "--", ".");
		mkdirSync(join(root, "lib"));
		sh(root, "mv", "src/server.ts", "lib/http.ts");
		// Staged, then committed, then committed with an edit.
		for (const at of [undefined, "HEAD", "HEAD"]) {
			if (at) commit();
			expect(await state(start, at)).toMatchObject({ state: "same", path: "lib/http.ts" });
			expect(await state(whole, at)).toMatchObject({ state: "same", path: "lib/http.ts" });
			expect(await state(lines, at)).toMatchObject({ state: "same", path: "lib/http.ts" });
			if (at) write("lib/http.ts", `// New\n${SERVER}`);
			if (at) break;
		}
		commit();
		expect(await state(start, "HEAD")).toMatchObject({ state: "same", path: "lib/http.ts", lines: [6, 9] });
		expect(await state(whole, "HEAD")).toMatchObject({ state: "changed", path: "lib/http.ts" });
	});

	test("moved to another file or class, and gone", async () => {
		const { ties, write, commit, state } = project();
		const start = await ties.tie("src/server.ts#start");
		const take = await ties.tie("src/server.ts#Pool.take");
		const port = await ties.tie("src/server.ts#port");
		const from = SERVER.indexOf("export function");
		const to = SERVER.indexOf("export class");
		write("src/start.ts", SERVER.slice(from, to));
		write(
			"src/server.ts",
			(SERVER.slice(0, from) + SERVER.slice(to))
				.replace("Pool", "Tank")
				.replace("export const port = 8787;", ""),
		);
		for (const at of [undefined, "HEAD"]) {
			if (at) commit();
			expect(await state(start, at)).toMatchObject({ state: "moved", path: "src/start.ts", symbol: "start" });
			expect(await state(port, at)).toEqual({ state: "gone" });
			// "take() { … }" is short, and stands in many classes.
			expect(await state(take, at)).toEqual({ state: "gone" });
		}
	});

	test("a file moved without git being told, and rewritten at the same time", async () => {
		const { ties, write, state, root } = project();
		const start = await ties.tie("src/server.ts#start");
		const port = await ties.tie("src/server.ts#port");
		const whole = await ties.tie("src/server.ts");
		mkdirSync(join(root, "lib"));
		renameSync(join(root, "src/server.ts"), join(root, "lib/server.ts"));
		expect(await state(start)).toMatchObject({ state: "moved", path: "lib/server.ts" });
		expect(await state(whole)).toMatchObject({ state: "same", path: "lib/server.ts" });
		write("lib/server.ts", SERVER.replace("8787", "1"));
		expect(await state(port)).toMatchObject({ state: "changed", path: "lib/server.ts" });
		rmSync(join(root, "lib/server.ts"));
		expect(await state(port)).toEqual({ state: "gone" });
	});

	test("a value in one manifest is not the same value in another", async () => {
		const { ties, write, commit, state, root } = project({ "a/package.json": '{ "version": "1.0.0" }' });
		const tie = await ties.tie("a/package.json#version");
		write("b/package.json", '{ "name": "b", "private": true, "scripts": {}, "version": "1.0.0" }');
		rmSync(join(root, "a/package.json"));
		commit();
		expect((await state(tie, "HEAD", "")).state).not.toBe("moved");
	});

	test("lines that a formatter gave another number", async () => {
		const { ties, write, state } = project({
			"a.ts": "// top\nconst list = [one, two, three];\nrun(list);\n",
		});
		const tie = await ties.tie("a.ts:2-3");
		write("a.ts", "// top\n// more\nconst list = [\n\tone,\n\ttwo,\n\tthree,\n];\nrun(list);\n");
		expect(await state(tie)).toMatchObject({ state: "same", lines: [3, 8] });
		write("a.ts", "// top\nconst list = [one, two];\nrun(list);\n");
		expect(await state(tie)).toMatchObject({ state: "changed", path: "a.ts" });
	});

	test("a commit that isn't here, and a branch without the file", async () => {
		const { ties, state, root, commit } = project();
		const tie = await ties.tie("src/server.ts#start");
		sh(root, "checkout", "-q", "--orphan", "other");
		sh(root, "rm", "-rfq", ".");
		commit();
		expect(await state(tie)).toEqual({ state: "gone" });
		expect(await state(tie, "main", "f".repeat(40))).toMatchObject({ state: "same" });
		expect(await state(tie, "HEAD", "f".repeat(40))).toEqual({ state: "gone" });
	});

	test("before the first commit", async () => {
		const root = temp();
		sh(root, "init", "-q");
		writeFileSync(join(root, "a.py"), "def f(): pass\n");
		const ties = openTies(root);
		open.push(ties);
		const tie = await ties.tie("a.py#f");
		expect(await ties.check([{ tie }])).toMatchObject([{ state: "same" }]);
		await expect(ties.tie("a.py", "HEAD")).rejects.toThrow("There is no commit HEAD");
	});

	test("nothing outside the repository is read, whatever a log from elsewhere says", async () => {
		const { ties, root, state } = project();
		const outside = temp();
		writeFileSync(join(outside, "key.ts"), "export const key = 1;");
		symlinkSync(outside, join(root, "link"));
		symlinkSync(join(outside, "key.ts"), join(root, "point.py"));
		const hash = (await ties.tie("src/server.ts")).hash;
		for (const path of [
			"link/key.ts",
			`../${outside.split("/").at(-1)}/key.ts`,
			join(outside, "key.ts"),
			".git/config",
			"a\0b",
		])
			expect(await state({ path, hash })).toEqual({ state: "gone" });
		// Git keeps where a link points to.
		await expect(ties.tie("point.py#key")).rejects.toThrow("no symbol key");
	});
});

test("files that aren't UTF-8, are binary, or are one huge line", async () => {
	const line = `var a=1;${"function f(a){return a?{b:[1,2,{c:'}'}]}:/[/]/}var x=f(2);".repeat(30_000)}function last(){return 1}`;
	const { ties, write, commit, state } = project({
		"latin.py": Buffer.from("name = 'caf\xe9'\ndef go(): return 'na\xefve'\n", "latin1"),
		"pic.png": Buffer.from([137, 80, 0, 1]),
		"min.js": line,
	});
	const go = await ties.tie("latin.py#go");
	const pic = await ties.tie("pic.png");
	const began = performance.now();
	const last = await ties.tie("min.js#last");
	expect(performance.now() - began).toBeLessThan(20_000);
	write("latin.py", Buffer.from("name = 'cafe'\ndef go(): return 'na\xeeve'\n", "latin1"));
	write("pic.png", Buffer.from([137, 80, 0, 2]));
	write("min.js", line.replace("var a=1", "var a=2"));
	commit();
	expect((await state(go, "HEAD")).state).toBe("changed");
	expect((await state(pic, "HEAD")).state).toBe("changed");
	expect((await state(last, "HEAD")).state).toBe("same");
}, 60_000);

test("has: whether a blob holds it", async () => {
	const { ties, write, commit, root } = project();
	const port = await ties.tie("src/server.ts#port");
	const lines = await ties.tie("src/server.ts:5-8");
	const before = sh(root, "rev-parse", "HEAD:src/server.ts");
	write("src/server.ts", `// one more line\n${SERVER.replace("8787", "9000")}`);
	commit();
	const after = sh(root, "rev-parse", "HEAD:src/server.ts");
	expect([await ties.has(port, before), await ties.has(port, after)]).toEqual([true, false]);
	expect([await ties.has(lines, before), await ties.has(lines, after)]).toEqual([true, true]);
	expect(await ties.has(port, "0".repeat(40))).toBe(false);
});

test("many at once share the work, and a second program doesn't do it again", async () => {
	const files: Record<string, string> = {};
	for (let f = 0; f < 200; f++)
		files[`src/${f}.ts`] = Array.from(
			{ length: 10 },
			(_, i) => `export function f${i}(a: number) {\n\treturn a + ${f * i};\n}\n`,
		).join("\n");
	const { ties, root, first } = project(files);
	const items = await Promise.all(
		Object.keys(files).flatMap((path) =>
			Array.from({ length: 10 }, async (_, i) => ({
				tie: await ties.tie(`${path}#f${i}`, first),
				from: first,
			})),
		),
	);
	expect(items).toHaveLength(2000);
	expect(new Set((await ties.check(items, first)).map((c) => c.state))).toEqual(new Set(["same"]));
	const again = openTies(root);
	open.push(again);
	const began = performance.now();
	expect((await again.check(items, first)).every((c) => c.state === "same")).toBe(true);
	// Under a second on a quiet machine. Tests share theirs.
	expect(performance.now() - began).toBeLessThan(5000);
	// A damaged store is only a slower start.
	again.close();
	ties.close();
	writeFileSync(join(root, ".git/crosstie/ties.db"), "not a database");
	const third = openTies(root);
	open.push(third);
	expect((await third.check(items.slice(0, 20), first)).every((c) => c.state === "same")).toBe(true);
	expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");
}, 60_000);
