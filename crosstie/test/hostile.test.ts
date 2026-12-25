// A repository somebody else made, or that an agent worked in: looking at it must not run what it names.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { open } from "../src/index.ts";
import { by, repo, sh, temp } from "./repo.ts";

/** A program that leaves a mark when it runs. */
function trap() {
	const folder = temp();
	const [path, mark] = [join(folder, "trap"), join(folder, "ran")];
	writeFileSync(path, `#!/bin/sh\necho "$@" >> "${mark}"\ncat\n`);
	chmodSync(path, 0o755);
	return { path, ran: () => existsSync(mark) };
}
/** Every command line git gets, for a machine whose git won't run such programs anyway. */
function recorded() {
	const folder = temp();
	const log = join(folder, "log");
	const before = process.env.PATH!;
	writeFileSync(join(folder, "git"), `#!/bin/sh\necho "$*" >> "${log}"\nPATH="${before}"\nexec git "$@"\n`);
	chmodSync(join(folder, "git"), 0o755);
	process.env.PATH = `${folder}${delimiter}${before}`;
	onTestFinished(() => {
		process.env.PATH = before;
	});
	return () => readFileSync(log, "utf8").trim().split("\n");
}
/** What git started, in its own words. */
function trace() {
	const file = join(temp(), "trace");
	process.env.GIT_TRACE = file;
	onTestFinished(() => {
		delete process.env.GIT_TRACE;
	});
	return () => readFileSync(file, "utf8");
}
async function use(root: string) {
	const memory = await open(root);
	try {
		const { piece } = await memory.remember({
			kind: "fact",
			claim: "The first line of a.txt says how many trains there are.",
			ties: ["a.txt"],
			by,
		});
		await memory.remember({
			kind: "decision",
			claim: "The board shows as many rows as there are trains.",
			ties: ["a.txt"],
			from: [piece.id],
			by,
		});
		writeFileSync(join(root, "a.txt"), "two\n");
		await memory.standing();
		await memory.recall({ query: "trains", files: ["a.txt"] });
		await memory.show(piece.id);
	} finally {
		memory.close();
	}
}

test("programs named in a repository's own config don't run", async () => {
	const root = repo();
	const { path, ran } = trap();
	const hooks = join(root, ".git/hooks");
	mkdirSync(hooks, { recursive: true });
	for (const name of ["reference-transaction", "post-index-change"]) cpSync(path, join(hooks, name));
	sh(root, "config", "core.fsmonitor", path);
	sh(root, "config", "gpg.program", path);
	sh(root, "config", "log.showSignature", "true");
	const lines = recorded();
	await use(root);
	expect(ran()).toBe(false);
	const bare = lines().filter(
		(line) => !/core\.fsmonitor=false .*core\.hooksPath=\/dev\/null .*log\.showSignature=false /.test(line),
	);
	expect(bare).toEqual([]);
});

test("git is never sent into a submodule's folder, where an agent can plant a repository", async () => {
	const root = repo();
	const inner = repo({ "x.txt": "x\n" });
	// As in a new worktree of a project with a submodule: the link is in the index, and the folder is free to fill.
	sh(root, "update-index", "--add", "--cacheinfo", `160000,${sh(inner, "rev-parse", "HEAD")},sub`);
	sh(root, "commit", "-qm", "Submodule");
	cpSync(inner, join(root, "sub"), { recursive: true });
	const { path, ran } = trap();
	sh(join(root, "sub"), "config", "core.fsmonitor", path);
	writeFileSync(join(root, "sub/x.txt"), "changed\n");
	const said = trace();
	await use(root);
	expect(said()).toContain("status");
	expect(said()).not.toMatch(/cd sub|--porcelain=2/);
	expect(ran()).toBe(false);
});
