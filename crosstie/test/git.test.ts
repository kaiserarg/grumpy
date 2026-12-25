import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Git, GitError } from "../src/git.ts";
import { repo, sh, temp } from "./repo.ts";

test("many lookups at once each get their own answer", async () => {
	const big = "x".repeat(3_000_000);
	const root = repo({ "a b.txt": "one\n", empty: "", big, "blob 3": "looks like a header" });
	const git = await Git.open(root);
	const names = [
		"HEAD:a b.txt",
		"HEAD:nope missing",
		"HEAD:empty",
		"HEAD:big",
		"",
		"HEAD:a\nHEAD",
		"HEAD:blob 3",
	];
	const asked = Array.from({ length: 300 }, (_, i) => names[i % names.length]!);
	const found = await Promise.all(asked.map((name) => git.read(name)));
	const want = ["one\n", undefined, "", big, undefined, undefined, "looks like a header"];
	expect(found.every((read, i) => read?.data.toString() === want[i % names.length])).toBe(true);
	expect(await git.info("HEAD")).toMatchObject({ type: "commit", oid: sh(root, "rev-parse", "HEAD") });
	git.close();
	await expect(git.info("HEAD")).rejects.toThrow("closed");
});

test("a commit made after the first lookup is found", async () => {
	const root = repo();
	const git = await Git.open(root);
	const before = await git.info("HEAD");
	sh(root, "commit", "-q", "--allow-empty", "-m", "Two");
	sh(root, "gc", "-q");
	expect((await git.info("HEAD"))?.oid).toBe(sh(root, "rev-parse", "HEAD"));
	expect((await git.info("HEAD"))?.oid).not.toBe(before?.oid);
	git.close();
});

test("git's variables from a hook don't lead to another repository", async () => {
	const [one, two] = [repo(), repo({ "b.txt": "two\n" })];
	process.env.GIT_DIR = join(two, ".git");
	try {
		const git = await Git.open(one);
		expect(git.root).toBe(one);
		expect(await git.read("HEAD:b.txt")).toBeNull();
		git.close();
	} finally {
		delete process.env.GIT_DIR;
	}
});

test("a failure says what git said, without the password in an address", async () => {
	const root = repo();
	writeFileSync(
		join(root, "fail"),
		"#!/bin/sh\necho \"fatal: can't reach 'https://me:secret@host/x'\" >&2; exit 3\n",
	);
	chmodSync(join(root, "fail"), 0o755);
	const git = await Git.open(root);
	const error = await git.run(["-c", "alias.fail=!./fail", "fail"]).catch((error) => error);
	expect(error).toBeInstanceOf(GitError);
	expect(error).toMatchObject({ code: 3, message: "fatal: can't reach 'https://host/x'" });
	git.close();
	await expect(Git.open(temp())).rejects.toThrow("not a git repository");
	await expect(Git.open("/no/such/folder")).rejects.toThrow("folder is missing");
});

test("git that was cut off while it asked a remote says as little as a remote that isn't there", () => {
	// Seen under load: the second git ends first, and ours never gets to name the missing object.
	expect(new GitError(["cat-file"], "SIGPIPE", "fatal: transport 'https' not allowed").isAway).toBe(true);
	expect(new GitError(["cat-file"], 128, "fatal: not a git repository").isAway).toBe(false);
});
