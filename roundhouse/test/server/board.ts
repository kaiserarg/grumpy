// A repository to work on, and a worker that needs no model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { onTestFinished } from "vitest";
import type { Assignment, Ended, Worker } from "../../src/server/board/worker.ts";

export function sh(cwd: string, command: string): string {
	return execFileSync("sh", ["-c", command], {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
	}).trim();
}
export function put(folder: string, files: Record<string, string>) {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), text);
	}
}
export function repo(files: Record<string, string> = { "README.md": "# A project\n" }): string {
	const path = mkdtempSync(join(tmpdir(), "board-repo-"));
	onTestFinished(() => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	sh(path, "git init -q -b main && git config user.name Person && git config user.email person@example.com");
	put(path, files);
	sh(path, "git add -A && git commit -q -m Start");
	return path;
}

type Act = (run: Assignment, heard: string[]) => Promise<Ended | undefined> | Ended | undefined;
/** Does what `act` says. Without an answer, it is done. `runs` keeps every assignment. */
export function fakeWorker(act: Act) {
	const runs: Assignment[] = [];
	const worker: Worker = {
		name: "hub",
		missing: () => null,
		start(_hub, run) {
			runs.push(run);
			const heard: string[] = [];
			const stopped = new Promise<Ended>((resolve) => {
				if (run.signal.aborted) resolve({ result: "stopped" });
				run.signal.addEventListener("abort", () => resolve({ result: "stopped" }));
			});
			const work = (async () => (await act(run, heard)) ?? { result: "done" as const, summary: "Did it." })();
			const done = Promise.race([stopped, work]);
			return {
				done,
				stop: async () => void (await done.catch(() => {})),
				message: (from, text) => heard.push(`${from}: ${text}`),
			};
		},
	};
	return { worker, runs };
}

/** Until `check` gives something, or fails with what it was waiting for. */
export async function until<T>(
	what: string,
	check: () => T | Promise<T>,
	ms = 30_000,
): Promise<NonNullable<T>> {
	const end = Date.now() + ms;
	for (;;) {
		const found = await check();
		if (found) return found;
		if (Date.now() > end) throw new Error(`Waited too long until ${what}.`);
		await wait(20);
	}
}
