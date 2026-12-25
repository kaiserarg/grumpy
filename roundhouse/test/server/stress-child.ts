// A hub in a process of its own with pretend agents, for the stress test that kills it again and again.
// Arguments: home, repository, tasks, agents, checks. What an agent does follows from its task's title.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { boardOf } from "../../src/server/board/board.ts";
import { addProject, addTask, projects } from "../../src/server/board/store.ts";
import type { Assignment, Ended, Worker } from "../../src/server/board/worker.ts";
import { openHub } from "../../src/server/hub.ts";

const [home, path, count, agents, checks] = process.argv.slice(2) as [string, string, string, string, string];

const sh = (cwd: string, command: string) => execFileSync("sh", ["-c", command], { cwd, stdio: "ignore" });

const habits = ["good", "good", "breaks once", "good", "strays", "hangs once", "good", "lies", "good"];
const habitOf = (number: number) => (number % 13 === 0 ? "never right" : habits[number % habits.length]!);

/** Both sides of every conflict, which is right for a list that everyone adds to. */
const settle = (text: string) => text.replace(/^(<{7}|={7}|>{7}).*\n/gm, "");

async function act(run: Assignment): Promise<Ended> {
	const { number } = run.task;
	const at = (name: string) => join(run.worktree, name);
	const habit = habitOf(number);
	const first = run.attempt === 0;
	await wait(20 + ((number * 37) % 100));
	const list = settle(readFileSync(at("list.txt"), "utf8"));
	writeFileSync(at("list.txt"), list.includes(`line ${number}\n`) ? list : `${list}line ${number}\n`);
	if (habit === "hangs once" && first) return new Promise(() => {});
	if (habit === "lies" && !run.feedback) {
		sh(run.worktree, "git checkout -q -- .");
		return { result: "done", summary: "All done, trust me." };
	}
	writeFileSync(at(`${number}.txt`), `${number}\n`);
	if (habit === "never right" || (habit === "breaks once" && !run.feedback)) writeFileSync(at("broken"), "x");
	else sh(run.worktree, "rm -f broken");
	// Does what it was told not to: commits, and on a branch of its own.
	if (habit === "strays" && first)
		sh(
			run.worktree,
			"git switch -qc stray-$$ && git add -A && git -c user.name=x -c user.email=x@x commit -qm Mine; true",
		);
	return { result: "done", summary: `Wrote ${number}` };
}

const worker: Worker = {
	name: "hub",
	missing: () => null,
	start(_hub, run) {
		const stopped = new Promise<Ended>((resolve) =>
			run.signal.addEventListener("abort", () => resolve({ result: "stopped" })),
		);
		run.emit({ type: "said", text: `Works on ${run.task.number}` });
		const done = Promise.race([stopped, act(run)]);
		return { done, stop: async () => void (await done.catch(() => {})), message: () => {} };
	},
};
// Half a minute goes by in a second, so that pauses and the end of quiet runs come within the test.
const start = Date.parse("2026-01-01T00:00:00Z");
const hub = openHub({
	home,
	workers: { hub: worker },
	now: () => new Date(start + (Date.now() - start) * 30),
});
if (!projects(hub).length) {
	const project = addProject(hub, path, { target: "main", agents: Number(agents), review: false, checks });
	for (let n = 1; n <= Number(count); n++) addTask(hub, project.id, { title: `Task ${n}: ${habitOf(n)}` });
}
process.on("unhandledRejection", (error) => {
	console.error("UNHANDLED", error);
	process.exit(3);
});
hub.bus.listen(({ topic, data }) => {
	if (topic === "landings" && (data as { text?: string }).text?.startsWith("$ ")) console.log("CHECKING");
});
const board = boardOf(hub);
board.start();
setInterval(() => {
	board.kick();
	// The person sees through the ones that lie.
	for (const { id } of hub.db.all<{ id: number }>(
		"SELECT id FROM tasks WHERE stuck LIKE '%changed nothing%'",
	))
		board.resume(id, "Do it.");
	const left = hub.db.get<{ n: number }>(
		"SELECT count(*) AS n FROM tasks WHERE state <> 'landed' AND stuck IS NULL",
	)!.n;
	if (!left && !hub.db.get("SELECT 1 FROM landings WHERE state IN ('waiting', 'checking')")) {
		console.log("QUIET");
	}
}, 200);
process.once("SIGTERM", async () => {
	await hub.close();
	process.exit(0);
});
