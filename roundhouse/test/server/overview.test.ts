import { expect, test } from "vitest";
import { addProject, addTask, place } from "../../src/server/board/store.ts";
import type { Overview } from "../../src/shared/overview.ts";
import { testApp } from "./helpers.ts";

test("says over all projects what waits and what ended in the time, each task once, as it stands now", async () => {
	const now = new Date("2026-12-25T09:00:00Z");
	const { hub, call } = await testApp({ now: () => now });
	const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
	const [one, two] = ["timetable", "website"].map(
		(name) => addProject(hub, `/nowhere/${name}`, { target: "main" }).id,
	) as [string, string];
	let runs = 0;
	const run = (task: number, hours: number | null, result: string | null, cost: number, note = "") =>
		hub.db.run(
			`INSERT INTO runs (id, task, agent, worker, started_at, beat_at, ended_at, result, cost, note)
				VALUES (?, ?, 'Agent 1', 'hub', ?, '', ?, ?, ?, ?)`,
			`r${++runs}`,
			task,
			ago(50),
			hours === null ? null : ago(hours),
			result,
			cost,
			note,
		);
	const landing = (project: string, task: number, hours: number, state: string) =>
		hub.db.run(
			"INSERT INTO landings (project, task, state, created_at, ended_at) VALUES (?, ?, ?, ?, ?)",
			project,
			task,
			state,
			ago(hours),
			ago(hours),
		);
	const add = (project: string, title: string) => addTask(hub, project, { title }).id;

	const map = add(one, "Map view");
	run(map, 30, "failed", 4);
	run(map, 5, "done", 1, "\n## Done\n- drew it");
	landing(one, map, 5, "failed");
	run(map, 3, "done", 2, "## The map has stations now\nand more");
	landing(one, map, 2, "landed");
	place(hub, map, "landed");
	const old = add(one, "Old");
	run(old, 40, "done", 9);
	landing(one, old, 40, "landed");
	place(hub, old, "landed");
	const site = add(two, "Fonts");
	run(site, 1, "stuck", 0.5);
	place(hub, site, "ready", { stuck: "Which font?" });
	const busy = add(two, "Colours");
	run(busy, null, null, 0.25);
	place(hub, busy, "working");

	const day = (await (await call("/api/overview?days=1")).json()) as Overview;
	expect(day.needs).toMatchObject([
		{ title: "Fonts", projectName: "website", why: "stuck", stuck: "Which font?" },
	]);
	expect(day.happened).toMatchObject([
		{ title: "Fonts", state: "ready", tries: 1, cost: 0.5, note: null },
		{ title: "Map view", state: "landed", at: ago(2), tries: 2, cost: 3, note: "The map has stations now" },
	]);
	expect(day.projects).toMatchObject([
		{ id: one, landed: 1, cost: 3, working: 0 },
		{ id: two, landed: 0, cost: 0.75, working: 1 },
	]);
	const week = (await (await call("/api/overview?days=7")).json()) as Overview;
	expect(week.happened.map((row) => row.title)).toEqual(["Fonts", "Map view", "Old"]);
	expect(week.projects[0]).toMatchObject({ landed: 2, cost: 16 });
	expect((await call("/api/overview?days=x")).status).toBe(400);
});

test("a project called Overview doesn't take the page's address", async () => {
	const { hub } = await testApp();
	expect(addProject(hub, "/nowhere/overview", { target: "main" }).id).toBe("overview-2");
});
