// The board and the hub's own agent together: from a card to a commit on main.
import { expect, test, vi } from "vitest";
import { hubWorker } from "../../src/server/agents/loop.ts";
import { boardOf } from "../../src/server/board/board.ts";
import type { AdapterEvent } from "../../src/server/providers/adapter.ts";
import type { Project, StepRow, Task, TaskDetail } from "../../src/shared/board.ts";
import { repo, sh, until } from "./board.ts";
import { addModel, testApp } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

const calls = (...tools: [string, object][]): AdapterEvent[] => {
	const parts = tools.map(([name, args], i) => ({ type: "tool_call" as const, id: `c${i}`, name, args }));
	const usage = { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 };
	return [...parts, { type: "done", stop: "tool", message: { role: "assistant", content: parts }, usage }];
};

test("a card is worked, sent back by its checks, put right and landed", async () => {
	const finish = calls(["finish", { summary: "Wrote it." }]);
	const turns = [
		calls(["write_file", { path: "one.txt", content: "wrong\n" }]),
		finish,
		// It was told once that the checks haven't run, and insists.
		finish,
		calls(["edit_file", { path: "one.txt", old: "wrong", new: "right" }]),
		calls(
			["run", { command: "grep right one.txt" }],
			["note", { claim: "one.txt has to say right.", files: "one.txt" }],
		),
		finish,
	];
	const app = await testApp({ workers: { hub: hubWorker }, script: () => turns.shift() });
	addModel(app.hub, "cloud/good");
	const path = repo();
	const ask = async <T>(url: string, json?: unknown) =>
		(await (await app.call(`/api/board${url}`, { json, method: json ? "POST" : "GET" })).json()) as T;
	const project = await ask<Project>("/projects", {
		...{ path, agents: 1, review: true, checks: "grep right one.txt" },
	});
	await ask<Task>(`/projects/${project.id}/tasks`, { title: "Write one" });
	boardOf(app.hub).start();
	const reaches = (what: string, ready: (task: Task) => boolean) =>
		until(what, async () => {
			const now = await ask<TaskDetail>(`/projects/${project.id}/tasks/1`);
			if (now.task.stuck) throw new Error(now.task.stuck);
			return ready(now.task) ? now : null;
		});
	const { task } = await reaches("it waits for a look", (task) => task.landing?.state === "passed");
	// Its note is about code that is only on its branch so far.
	const learned = await app.call(`/api/memory/${project.id}/tasks/1`);
	expect(await learned.json()).toMatchObject([
		{ state: "holds", piece: { claim: "one.txt has to say right." } },
	]);
	await app.call(`/api/board/tasks/${task.id}/land`, { method: "POST" });
	const detail = await reaches("it landed", (task) => task.state === "landed");
	expect(sh(path, "git show main:one.txt")).toBe("right");
	expect(detail.runs).toHaveLength(2);
	expect(detail.task.tokens).toBe(6 * 1010);
	expect(detail.task.cost).toBeGreaterThan(0);

	// The second run went on in the first one's history, and was told what failed.
	const told = app.calls[3]!.messages;
	expect(JSON.stringify(told)).toContain("wrong");
	expect(JSON.stringify(told.at(-1))).toContain("Before you go on");
	const { steps } = await ask<{ steps: StepRow[] }>(`/runs/${detail.runs.at(-1)!.id}/steps`);
	const edits = await Promise.all(
		detail.runs.map((run) => ask<{ steps: StepRow[] }>(`/runs/${run.id}/steps`)),
	);
	expect(edits.flatMap((run) => run.steps).filter((row) => row.step.type === "edit")).toHaveLength(2);
	expect(steps.length).toBeGreaterThan(3);
});
