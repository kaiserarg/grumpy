import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { onlySignature } from "../src/aim.ts";
import { open } from "../src/index.ts";
import { by, repo, sh } from "./repo.ts";

const subject = { path: "src/a.ts", symbol: "Pool.take", signature: "take(count:number,safe?:boolean)" };

describe("what only the signature can make false", () => {
	test.each([
		"The method take in src/a.ts takes a count and an optional safe.",
		"`Pool.take()` takes two arguments, count and safe",
		"The function formerly known as grab in src/a.ts is now called take",
		"grab was renamed to take",
		"take is defined in a.ts",
	])("%s", (claim) => expect(onlySignature(claim, subject)).toBe(true));

	test("names with every kind of mark in them", () => {
		const odd = { path: "my-lib/(a)+[b]/$x{1}.ts", symbol: "$do", signature: "$do()" };
		expect(onlySignature("old$one in my-lib/(a)+[b]/$x{1}.ts is now called $do", odd)).toBe(true);
	});

	test.each([
		"take returns the count",
		"take takes a count and removes it",
		"take takes a count in milliseconds",
		"take is safe",
		"take takes no lock",
		"take is called once",
		"take is called by grab",
		"grab is not called take",
		"take is defined in b.ts",
		"The function that everybody calls is called take",
		"take takes a count. It never waits",
		"take takes a count, never safe",
		"take was renamed to take",
		"give takes a count",
		"take",
		"",
	])("not: %s", (claim) => expect(onlySignature(claim, subject)).toBe(false));
});

async function project(files: Record<string, string>) {
	const root = repo({});
	const save = (path: string, text: string) => {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), text);
		sh(root, "add", "-A");
		sh(root, "commit", "-qm", "Next");
	};
	for (const [path, text] of Object.entries(files)) save(path, text);
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const learn = async (claim: string, tie: string, more: object = {}) => {
		const kept = await memory.remember({ kind: "fact", claim, ties: [tie], by, ...more });
		return kept.piece;
	};
	const state = async (id: string) => (await memory.show(id))!;
	return { root, save, memory, learn, state };
}

const POOL = (body: string, args = "count: number") =>
	`export class Pool {\n\ttake(${args}) {\n\t\treturn ${body};\n\t}\n}\n`;

test("an edit in the body leaves a claim about the signature alone, and no other claim", async () => {
	const { save, memory, learn, state } = await project({ "a.ts": POOL("count") });
	const takes = await learn("take takes a count", "a.ts#take");
	const does = await learn("take gives back what it was given", "a.ts#take");
	const reason = await learn("Pool.take takes one argument, count", "a.ts#take", { why: "It gives it back" });
	const rule = await learn("The method take takes a count", "a.ts#take", { kind: "rule" });
	expect(takes.ties).toMatchObject([{ symbol: "Pool.take", signature: true }]);
	for (const { ties } of [does, reason, rule]) expect(ties[0]).not.toHaveProperty("signature");

	save("a.ts", POOL("count + 1"));
	expect((await state(takes.id)).state).toBe("holds");
	for (const { id } of [does, reason, rule]) expect((await state(id)).state).toBe("check");

	save("a.ts", POOL("count + 1", "count: number, wait: boolean"));
	expect(await state(takes.id)).toMatchObject({
		state: "check",
		because: expect.stringContaining("The signature of a.ts#Pool.take changed"),
	});
	await memory.confirm(takes.id, by);
	save("a.ts", POOL("count + 2", "count: number, wait: boolean"));
	expect((await state(takes.id)).state).toBe("holds");

	// Another function that takes the same is not this one.
	save("a.ts", "export const nothing = 1;\n");
	save("b.ts", POOL("1", "count: number, wait: boolean"));
	expect((await state(takes.id)).state).toBe("check");
});

test("a value is tied to what holds it, when there is only one such thing", async () => {
	const { save, learn, state } = await project({
		"conf.ts": "export const port = 8787;\nexport const host = 'a';\n",
		"twice.ts": "let port = 8787;\nexport const start = () => {\n\tport = 1;\n};\n",
		"package.json": '{ "version": "1.0.0", "scripts": {}, "x": { "version": "1.0.0" } }',
	});
	const port = await learn("port in conf.ts is 8787", "conf.ts");
	const wrong = await learn("host in conf.ts is b", "conf.ts");
	const twice = await learn("port in twice.ts is 8787", "twice.ts");
	const version = await learn("version in package.json is 1.0.0", "package.json");
	expect(port.ties[0]).toMatchObject({ symbol: "port" });
	expect(version.ties[0]).toMatchObject({ symbol: "version" });
	for (const { ties } of [wrong, twice]) expect(ties[0]).not.toHaveProperty("symbol");
	save("conf.ts", "export const port = 8787;\nexport const host = 'b';\n");
	expect((await state(port.id)).state).toBe("holds");
	expect((await state(wrong.id)).state).toBe("check");
	save("conf.ts", "export const port = 1;\nexport const host = 'b';\n");
	expect((await state(port.id)).state).toBe("check");
});

test("signatures, and what has none", async () => {
	const files = {
		"a.js": [
			"export async function plain(a, { b, c } = {}) { return a }",
			"const arrow = async (x) => { return x }",
			"const short = y => y",
			"const old = function named(z) { return z }",
			"class Box extends Base { fill(w) { return w } }",
			"const count = 3",
			"module.exports = { plain, count }",
		].join("\n"),
		"b.py":
			"@cached\ndef get(\n    key: str = 'a',\n) -> dict[str, int]:\n    return {key: 1}\n\nclass A(B):\n    def go(self): return 1\n",
	};
	const { save, learn } = await project(files);
	const signed = async (name: string, path: string, old: string) =>
		(await learn(`${old} in ${path} is now called ${name}`, `${path}#${name}`)).ties[0]!;
	const js = ["plain", "arrow", "short", "old", "Box", "Box.fill"];
	const py = ["get", "A", "A.go"];
	const before = await Promise.all([
		...js.map((name, i) => signed(name, "a.js", `was${i}`)),
		...py.map((name, i) => signed(name, "b.py", `were${i}`)),
	]);
	expect(before.map(({ signature }) => signature)).toEqual(before.map(() => true));
	expect(await signed("count", "a.js", "amount")).not.toHaveProperty("signature");
	// Every body differs, and no signature does.
	save("a.js", files["a.js"].replace(/return \w/g, "return 9").replace("=> y", "=> y * 2"));
	save("b.py", files["b.py"].replaceAll("return ", "return 1 or "));
	const after = await Promise.all([
		...js.map((name, i) => signed(name, "a.js", `had${i}`)),
		...py.map((name, i) => signed(name, "b.py", `have${i}`)),
	]);
	expect(after).toEqual(before);
});
