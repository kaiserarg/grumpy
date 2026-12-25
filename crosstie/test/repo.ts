import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { NewEvent } from "../src/events.ts";

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A folder that is gone after the test. */
export function temp(): string {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "crosstie-")));
	folders.push(folder);
	return folder;
}

// The settings of whoever runs the tests don't count.
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
Object.assign(process.env, env);

/** Runs git in a folder, as somebody. */
export function sh(cwd: string, ...args: string[]): string {
	const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
	return execFileSync("git", [...who, ...args], { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
}

/** A repository with one commit. It has no user.name of its own. */
export function repo(files: Record<string, string> = { "a.txt": "one\n" }): string {
	const root = temp();
	sh(root, "init", "-q", "-b", "main");
	sh(root, "config", "gc.auto", "0");
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
	sh(root, "add", "-A");
	sh(root, "commit", "-q", "--allow-empty", "-m", "Start");
	return root;
}

export const by = { agent: "test", trust: "agent" } as const;
export function fact(claim: string, more: object = {}): NewEvent {
	return {
		t: "piece",
		kind: "fact",
		claim,
		ties: [],
		from: [],
		at: "",
		on: "2026-07-14T10:00:00.000Z",
		by,
		...more,
	} as NewEvent;
}
