// A hub in a process of its own, for the test that kills it. Arguments: home, repository, what to do.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { boardOf } from "../../src/server/board/board.ts";
import { addProject, addTask, projects } from "../../src/server/board/store.ts";
import type { Worker } from "../../src/server/board/worker.ts";
import { openHub } from "../../src/server/hub.ts";

const [home, path, mode] = process.argv.slice(2) as [string, string, "work" | "check" | "moved" | "finish"];
const worker: Worker = {
	name: "hub",
	missing: () => null,
	start(_hub, run) {
		if (mode === "work") {
			writeFileSync(join(run.worktree, "half.txt"), "half");
			console.log("WORKING");
			return { done: new Promise(() => {}), stop: async () => {}, message: () => {} };
		}
		writeFileSync(join(run.worktree, "rest.txt"), "rest");
		return {
			done: Promise.resolve({ result: "done", summary: "" }),
			stop: async () => {},
			message: () => {},
		};
	},
};
const hub = openHub({ home, workers: { hub: worker } });
if (!projects(hub).length) {
	const project = addProject(hub, path, { target: "main", agents: 1, review: false });
	addTask(hub, project.id, { title: "Survive" });
}
hub.db.run(
	"UPDATE projects SET checks = ?",
	mode === "check" ? "echo CHECKING; sleep 60" : "test -f half.txt",
);
hub.bus.listen(({ topic, data }) => {
	// For the test's message, if it waits in vain.
	if (topic === "runs") console.log(JSON.stringify(hub.db.all("SELECT result, note FROM runs")));
	if (topic === "landings" && (data as { text?: string }).text === "CHECKING\n") console.log("CHECKING");
	if (mode === "moved" && topic === "landings") {
		if (!hub.db.get("SELECT 1 FROM landings WHERE state = 'landed'")) return;
		console.log("MOVED");
		process.kill(process.pid, "SIGKILL"); // Before the task hears of it.
	}
	if (topic === "tasks" && hub.db.get("SELECT 1 FROM tasks WHERE state = 'landed'")) console.log("LANDED");
});
boardOf(hub).start();
if (hub.db.get("SELECT 1 FROM tasks WHERE state = 'landed'")) console.log("LANDED");
setInterval(() => {}, 1000);
