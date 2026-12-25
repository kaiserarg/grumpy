import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, test, vi } from "vitest";
import type { Piece, Standing } from "../src/types.ts";
import { repo, sh, temp } from "./repo.ts";

// Every command is a process of its own. On a machine that is busy with other tests, that adds up.
vi.setConfig({ testTimeout: 240_000 });

const CLI = join(import.meta.dirname, "../src/cli.ts");
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
	if (value !== undefined && !/^(CROSSTIE_(?!HOME)|CLAUDE|GIT_DIR)/.test(key)) env[key] = value;
}

type Result = { code: number; out: string; err: string };
function run(cwd: string, ...args: string[]): Promise<Result> {
	return new Promise((resolve) => {
		const child = execFile(process.execPath, [CLI, ...args], { cwd, env }, (error, out, err) =>
			resolve({ code: error ? Number(error.code) : 0, out, err }),
		);
		child.stdin?.end();
	});
}
async function remember(root: string, ...args: string[]): Promise<Piece> {
	const result = await run(root, "remember", ...args, "--json");
	expect(result, result.err).toMatchObject({ code: 0, err: "" });
	return JSON.parse(result.out).piece;
}
const CODE = "export function port() {\n\treturn 8787;\n}\n";

test("remember, recall, change the code, check, confirm", async () => {
	const root = repo({ "server.ts": CODE });
	const piece = await remember(root, "The port is fixed", "--kind", "decision", "--tie", "server.ts#port");
	expect(piece).toMatchObject({ kind: "decision", by: { agent: "cli", trust: "agent" } });
	expect((await run(root, "recall", "port")).out).toContain("The port is fixed");
	expect(await run(root, "check")).toMatchObject({ code: 0 });

	writeFileSync(join(root, "server.ts"), CODE.replace("8787", "9000"));
	const check = await run(root, "check");
	expect(check).toMatchObject({ code: 1, out: expect.stringContaining(piece.id.slice(0, 8)) });
	expect(await run(root, "check", "other.ts")).toMatchObject({ code: 0 });
	expect(await run(root, "check", ".")).toMatchObject({ code: 1 });
	expect((await run(root, "confirm", piece.id.slice(0, 6))).code).toBe(0);
	expect(await run(root, "check")).toMatchObject({ code: 0 });
	expect((await run(root, "why", piece.id)).out).toContain("confirmed (read)");
	expect((await run(root, "show", piece.id)).out).toContain("server.ts#port");

	expect((await run(root, "refute", piece.id, "It moved")).out).toContain("refuted");
	const all: Standing[] = JSON.parse((await run(root, "log", "--state", "refuted", "--json")).out);
	expect(all.map((standing) => standing.piece.id)).toEqual([piece.id]);
	expect((await run(root, "withdraw", piece.id, "Wrong")).out).toContain("Withdrew");
});

test("it stops a commit from a hook, and works from a folder below", async () => {
	const root = repo({ "server.ts": CODE });
	mkdirSync(join(root, "deep"));
	await remember(join(root, "deep"), "The port is fixed", "--kind", "fact", "--tie", "server.ts#port");
	writeFileSync(
		join(root, ".git/hooks/pre-commit"),
		`#!/bin/sh\nexec "${process.execPath}" "${CLI}" check\n`,
		{
			mode: 0o755,
		},
	);
	writeFileSync(join(root, "server.ts"), CODE.replace("8787", "9000"));
	expect(() => sh(root, "commit", "-qam", "Change")).toThrow("piece of memory to check");
	expect(await run(join(root, "deep"), "check", "../server.ts")).toMatchObject({ code: 1 });
	expect(await run(root, "check", "../elsewhere")).toMatchObject({
		code: 2,
		err: expect.stringContaining("outside"),
	});
});

test("paths as they are typed in a folder, and reasons without quotes", async () => {
	const root = repo();
	const app = join(root, "app");
	mkdirSync(join(app, "src"), { recursive: true });
	for (const name of ["app/src/a.ts", "app/src/b#c.ts", "top.ts"]) writeFileSync(join(root, name), CODE);
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "Files");
	const tied = async (tie: string) =>
		(await remember(app, `The file ${tie} has a port`, "--kind", "fact", "--tie", tie)).ties[0];
	const first = await tied("src/a.ts#port");
	expect(first).toMatchObject({ path: "app/src/a.ts", symbol: "port" });
	expect(await tied("./src/a.ts:1-2")).toMatchObject({ path: "app/src/a.ts", lines: [1, 2] });
	expect(await tied("src/b#c.ts")).toMatchObject({ path: "app/src/b#c.ts" });
	expect(await tied("../top.ts")).toMatchObject({ path: "top.ts" });
	expect(await tied("top.ts#port")).toMatchObject({ path: "top.ts", symbol: "port" });
	expect((await run(app, "recall", "--file", "src/a.ts")).out).toContain("The file src/a.ts#port has a port");
	expect((await run(app, "recall", "--file", "src/none.ts")).err).toContain("There is no src/none.ts");
	const [{ piece }] = JSON.parse((await run(root, "log", "--json")).out);
	expect((await run(app, "refute", piece.id, "it", "has", "none")).out).toContain("it has none.");
	expect(await run(join(root, ".git"), "log")).toMatchObject({
		code: 2,
		err: expect.stringMatching(/no files/),
	});
});

test("a squash that was changed on the way in is told by hand", async () => {
	const root = repo();
	sh(root, "switch", "-qc", "feature");
	for (const name of ["one.txt", "two.txt"]) {
		writeFileSync(join(root, name), "1\n");
		sh(root, "add", "-A");
		sh(root, "commit", "-qm", name);
	}
	const piece = await remember(root, "The numbers start at one", "--kind", "decision");
	sh(root, "switch", "-q", "main");
	writeFileSync(join(root, "main.txt"), "m\n");
	sh(root, "merge", "-q", "--squash", "feature");
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "Feature, and more");
	expect((await run(root, "recall", "numbers")).out).toContain("Nothing is known");
	const said = await run(root, "landed", "feature");
	expect(said).toMatchObject({ code: 0, out: expect.stringContaining("2 commits of feature") });
	expect(said.out).toContain(piece.id.slice(0, 8));
	expect((await run(root, "recall", "numbers")).out).toContain("The numbers start at one");
	expect(await run(root, "landed", "main")).toMatchObject({
		code: 2,
		err: expect.stringContaining("already"),
	});
	expect(await run(root, "landed", "--to", "HEAD", "nope")).toMatchObject({ code: 2 });
});

test("a proof from someone else doesn't run because --yes was given", async () => {
	const remote = temp();
	sh(remote, "init", "-q", "--bare");
	const [mine, theirs] = [repo({ "server.ts": CODE }), temp()];
	sh(mine, "push", "-q", remote, "main");
	sh(theirs, "clone", "-q", "-b", "main", remote, "app");
	const clone = join(theirs, "app");
	const proof = "touch ran; grep -q 8787 server.ts";
	const piece = await remember(
		clone,
		"The port is 8787",
		"--kind",
		"fact",
		"--tie",
		"server.ts",
		"--proof",
		proof,
	);
	sh(mine, "remote", "add", "origin", remote);
	expect((await run(mine, "show", piece.id)).out).toContain(proof);
	// Not the same: what is confirmed in one folder also counts for the same code in the other.
	for (const root of [mine, clone]) writeFileSync(join(root, "server.ts"), `${CODE}// ${root}\n`);

	const refused = await run(mine, "prove", "--yes");
	expect(refused).toMatchObject({ code: 2, err: expect.stringContaining("1 proof not run") });
	expect(refused.err).toContain(proof);
	expect(await run(mine, "prove", piece.id, "--yes")).toMatchObject({ code: 2 });
	expect(existsSync(join(mine, "ran"))).toBe(false);

	expect(await run(clone, "prove", "--yes")).toMatchObject({
		code: 0,
		out: expect.stringContaining("confirmed"),
	});
	expect(await run(mine, "prove", "--trust-all")).toMatchObject({ code: 0 });
	expect(existsSync(join(mine, "ran"))).toBe(true);
	writeFileSync(join(mine, "server.ts"), "gone\n");
	expect(await run(mine, "prove", "--yes")).toMatchObject({
		code: 1,
		out: expect.stringContaining("refuted"),
	});
});

test("mistakes are named, with exit code 2 and no stack", async () => {
	const root = repo();
	for (const [args, message] of [
		[["remeber", "x"], 'no command "remeber"'],
		[["remember", "x"], "--kind is one of"],
		[["recall", "x", "--budget", "many"], "whole number"],
		[["recall", "x", "--write"], "doesn't take --write"],
		[["recall", "--fil", "x"], "--fil"],
		[["show", "abcdef"], "no piece abcdef"],
		[["refute", "abcdef"], "needs a reason"],
		[["refute", "abcdef", "two", "words"], 'no piece "abcdef"'],
		[["show", "abcdef", "two"], "quotes"],
		[["decide", "pricing"], "needs the answer"],
		[["mcp", "--as", "boss"], "product or coding"],
	] as [string[], string][]) {
		const result = await run(root, ...args);
		expect(result, args.join(" ")).toMatchObject({ code: 2, out: "", err: expect.stringContaining(message) });
		expect(result.err.trim().split("\n"), result.err).toHaveLength(1);
	}
	expect(await run(temp(), "log")).toMatchObject({
		code: 2,
		err: expect.stringContaining("not in a git repository"),
	});
	expect(await run(temp(), "--help")).toMatchObject({ code: 0, err: "" });
});

test("text from the memory can't steer the terminal", async () => {
	const root = repo();
	const piece = await remember(
		root,
		"Colours come from the theme file",
		"--kind",
		"fact",
		"--why",
		"\u001b[2Jgone \u202etxt",
	);
	const { out } = await run(root, "show", piece.id);
	expect(out).toContain("\\u001b[2Jgone \\u202etxt");
});

for (const mode of ["legacy", "auto"] as const) {
	test(`a coding tool works with it over MCP (${mode} protocol)`, async () => {
		const root = repo({ "server.ts": CODE });
		const client = new Client({ name: "some-editor", version: "1.0.0" }, { versionNegotiation: { mode } });
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [CLI, "mcp"],
				cwd: root,
				env,
				stderr: "pipe",
			}),
		);
		expect(client.getInstructions()).toContain("Call recall before");
		const { tools } = await client.listTools();
		expect(tools.map(({ name }) => name)).toEqual([
			"ask",
			"recall",
			"since",
			"question",
			"remember",
			"confirm",
			"refute",
			"show",
		]);
		const call = async (name: string, args: Record<string, unknown> = {}) => {
			const { content, isError } = await client.callTool({ name, arguments: args });
			return { text: (content as { text: string }[])[0]?.text ?? "", isError: Boolean(isError) };
		};
		expect((await call("recall", { files: ["server.ts"] })).text).toContain("Nothing is known");
		const kept = await call("remember", {
			kind: "fact",
			claim: "The port is 8787",
			ties: ["server.ts#port"],
		});
		expect(kept).toMatchObject({ isError: false, text: expect.stringMatching(/^Kept as [a-z2-7]{8}\.$/) });
		expect((await call("recall", { files: ["server.ts"] })).text).toContain("The port is 8787");
		expect((await call("since")).text).toBe("Nothing changed.");
		await run(root, "remember", "Ports come from the platform team", "--kind", "rule");
		expect((await call("since")).text).toContain("platform team");
		expect((await call("show", { id: "zzzzzz" })).isError).toBe(true);
		expect((await call("remember", { kind: "nonsense", claim: "x" })).isError).toBe(true);
		// A model can be talked into this by something it reads, so a person sees the command first.
		await call("remember", {
			kind: "fact",
			claim: "The port is written once in server.ts",
			ties: ["server.ts"],
			proof: "touch ran",
		});
		writeFileSync(join(root, "server.ts"), "export const port = 1;\n");
		expect(await run(root, "prove", "--yes")).toMatchObject({
			code: 2,
			err: expect.stringContaining("by a model"),
		});
		expect(existsSync(join(root, "ran"))).toBe(false);
		await client.close();
		const [, , first] = JSON.parse((await run(root, "log", "--json")).out) as Standing[];
		expect(first?.piece.by).toMatchObject({ agent: "some-editor", trust: "agent" });
		expect(realpathSync(root)).toBe(root);
	});
}

test("a product agent decides over MCP without a repository, and a person sees it from one", async () => {
	const client = new Client({ name: "planner", version: "1.0.0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [CLI, "mcp", "--as", "product", "--project", "Shop"],
			cwd: temp(),
			env,
			stderr: "pipe",
		}),
	);
	expect(client.getInstructions()).toContain("Every subject");
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const { content, isError } = await client.callTool({ name, arguments: args });
		return { text: (content as { text: string }[])[0]?.text ?? "", isError: Boolean(isError) };
	};
	const trial = { subject: "pricing.trial", why: "Setup takes a week" };
	expect((await call("decide", { ...trial, answer: "The trial lasts 14 days." })).text).toMatch(/^Decided/);
	const second = await call("decide", { ...trial, answer: "The trial lasts 7 days." });
	expect(second).toMatchObject({ isError: true, text: expect.stringContaining("replaces:") });
	await client.close();

	const root = repo();
	expect((await run(root, "join", "shop")).out).toContain("part of Shop");
	expect((await run(join(root), "ask", "pricing.trial")).out).toContain("why: Setup takes a week");
	expect(await run(root, "ask", "pricing.seats")).toMatchObject({ code: 1 });
	expect(await run(temp(), "ask", "pricing")).toMatchObject({
		code: 2,
		err: expect.stringContaining("--project"),
	});
	const copy = join(temp(), "copy.jsonl");
	writeFileSync(copy, (await run(root, "export")).out);
	expect((await run(temp(), "import", copy, "--project", "Copy")).out).toContain("Got 1 event");
	expect(JSON.parse((await run(root, "projects", "--json")).out)).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ name: "Shop" }),
			expect.objectContaining({ name: "Copy" }),
		]),
	);
});
