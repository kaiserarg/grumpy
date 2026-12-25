// The project that people see first: a board with something in every column, on a real repository with a memory.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { addRepeat, editRepeat } from "../../src/server/board/repeats.ts";
import { addProject, addTask, commandsOf } from "../../src/server/board/store.ts";
import type { Hub } from "../../src/server/hub.ts";
import type { Step } from "../../src/shared/board.ts";
import type { Sample } from "./memory.ts";

const opus = "anthropic/claude-opus-5-6";
const haiku = "anthropic/claude-haiku-5-5";

/** A project with a task in every state a card can show, one with nothing in it, and one whose checks fail. */
export function seedBoard(hub: Hub, sample: Sample) {
	const path = join(hub.home, "timetable");
	cpSync(sample.path, path, { recursive: true });
	const minutesAgo = (minutes: number) => new Date(hub.now().getTime() - minutes * 60_000).toISOString();
	const project = addProject(hub, path, { target: "main", checks: "pnpm check", agents: 3 }).id;
	// The oldest, and so the first in every list.
	hub.db.run("UPDATE projects SET created_at = '2026-11-02T09:00:00.000Z' WHERE id = ?", project);
	const base = sample.commits["Say hello on the front page"]!.sha;

	const add = (
		title: string,
		state: "idea" | "ready" | "working" | "review" | "landed",
		{ needs = [], doneWhen = "" }: { needs?: number[]; doneWhen?: string } = {},
	) => {
		const task = addTask(hub, project, {
			title,
			doneWhen,
			state: "ready",
			priority: 2,
			needs,
			worker: null,
			model: null,
		});
		const branch = `task/${task.number}-${title.toLowerCase().replaceAll(" ", "-")}`;
		const begun = state === "working" || state === "review";
		if (state !== "ready")
			hub.db.run(
				"UPDATE tasks SET state = ?, branch = ?, base_sha = ? WHERE id = ?",
				state,
				begun ? branch : null,
				begun ? base : null,
				task.id,
			);
		return task.id;
	};
	let runs = 0;
	/** Without `minutes.to` it is still going, and its last step shows on the card. */
	const run = (
		task: number,
		minutes: { from: number; to?: number },
		{ cost, tokens, note = null }: { cost: number; tokens: number; note?: string | null },
		steps: Step[],
	) => {
		const id = `board-${++runs}`;
		const model = runs % 3 === 2 ? haiku : opus;
		const { from, to } = minutes;
		hub.db.run(
			`INSERT INTO runs (id, task, agent, worker, model, started_at, beat_at, ended_at, result, note, tokens, cost)
			VALUES (?, ?, ?, 'hub', ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			task,
			`Agent ${(runs % 3) + 1}`,
			model,
			minutesAgo(from),
			minutesAgo(to ?? 0),
			to === undefined ? null : minutesAgo(to),
			to === undefined ? null : "done",
			note,
			tokens,
			cost,
		);
		const all: Step[] = [{ type: "model", model }, ...steps];
		const end = to ?? 1;
		for (const [index, step] of all.entries())
			hub.db.run(
				"INSERT INTO run_events (run, at, body) VALUES (?, ?, ?)",
				id,
				minutesAgo(end + ((from - end) * (all.length - 1 - index)) / all.length),
				JSON.stringify(step),
			);
		return id;
	};
	let calls = 0;
	const tool = (kind: "read" | "command", title: string, output?: string): Step[] => {
		const id = `b${++calls}`;
		const begun: Step = { type: "tool", id, kind, title };
		return output === undefined ? [begun] : [begun, { type: "tool_done", id, ok: true, output }];
	};
	const said = (text: string): Step => ({ type: "said", text });
	const landing = (
		task: number,
		by: string,
		state: "checking" | "passed" | "landed",
		{ sha, at, output = "" }: { sha: string; at: string; output?: string },
	) =>
		hub.db.run(
			`INSERT INTO landings (project, task, run, land, state, sha, onto, output, created_at, started_at, ended_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			project,
			task,
			by,
			Number(state === "landed"),
			state,
			sha,
			base,
			output,
			at,
			at,
			state === "checking" ? null : at,
		);

	for (const [title, cost, note, minutes] of [
		["Refuse a booking without seats", 0.31, "Zero seats are refused, with a message for the person."],
		["Move to port 9000", 0.02, "The port is in one place now."],
		["Search crossings by day", 0.44, "It gives 20 at most, the next one first."],
		["Say which port is taken", 0.08, "It names the program that has the port, when the system tells.", 38],
	] as [title: string, cost: number, note: string, minutes?: number][]) {
		const id = add(title, "landed");
		const { sha, at } = minutes ? { sha: base, at: minutesAgo(minutes) } : sample.commits[title]!;
		const ago = (hub.now().getTime() - Date.parse(at)) / 60_000;
		const by = run(id, { from: ago + 19, to: ago + 2 }, { cost, tokens: Math.round(cost * 210_000), note }, [
			...tool("command", "pnpm check", "Tests  14 passed (14)"),
			said(note),
		]);
		landing(id, by, "landed", { sha, at, output: "> pnpm check\n\nTests  14 passed (14)\n" });
		hub.db.run("UPDATE tasks SET landed_sha = ?, updated_at = ? WHERE id = ?", sha, at, id);
	}

	const exported = add("Export the timetable as CSV", "review", {
		doneWhen: "A spreadsheet opens it, also when a name has a comma in it.",
	});
	landing(
		exported,
		run(
			exported,
			{ from: 40, to: 4 },
			{ cost: 1.42, tokens: 301_000, note: "One line for each crossing. A test covers commas in a name." },
			[
				...tool("read", "Read src/search/search.ts", "export function search(day: string, limit = 20) {"),
				said("Fields with a comma or a quote need quotes around them. I'll test that first."),
				...tool("command", "node --test test/export.test.ts", "# pass 1\n# fail 0"),
			],
		),
		"passed",
		{
			sha: sample.commits["Export the timetable as CSV"]!.sha,
			at: minutesAgo(3),
			output: "> pnpm check\n\nTests  15 passed (15)\n",
		},
	);
	const uploads = add("Retry uploads that were cut off", "review");
	landing(
		uploads,
		run(
			uploads,
			{ from: 21, to: 2 },
			{ cost: 0.05, tokens: 88_000, note: "It tries four times, a little later each time." },
			[said("An answer of 500 or more is worth another try. One of 400 is not.")],
		),
		"checking",
		{ sha: sample.commits["Retry uploads that were cut off"]!.sha, at: minutesAgo(1) },
	);

	const search = add("Search harbours by their short codes too", "working");
	run(search, { from: 14 }, { cost: 0.42, tokens: 96_000 }, [
		...tool("read", "Read src/search/search.ts", "export function search(day: string, limit = 20) {"),
		said("Codes are three letters, so I'll look for an exact code first, and for names after that."),
		...tool("command", "pnpm vitest run test/search.test.ts"),
	]);
	const filter = add("Keep the filter when going back to the list", "working");
	run(filter, { from: 3 }, { cost: 0.03, tokens: 9_000 }, tool("read", "Read src/web/list/Filter.tsx"));
	const dates = add("Upgrade to the new date library", "working");
	hub.db.run(
		"INSERT INTO approvals (id, run, command, at) VALUES ('board-approval', ?, 'pnpm add temporal-kit', ?)",
		run(dates, { from: 22 }, { cost: 0.77, tokens: 140_000 }, tool("read", "Read package.json")),
		minutesAgo(1),
	);

	const table = add("Add a table for delays", "ready", { needs: [search] });
	add("Show delays on the harbour page", "ready", { needs: [table, filter] });
	const midnight = add("Decide what happens to crossings that run past midnight", "ready");
	hub.db.run(
		"UPDATE tasks SET stuck = ? WHERE id = ?",
		"Should a crossing that leaves at 23:50 count for the day it leaves or the day it arrives? Both are used in the code.",
		midnight,
	);
	add("Write the setup guide for new people", "ready");
	add("A quiet mode for the notifications at night", "idea");
	add("Map view", "idea");

	addRepeat(hub, project, { title: "Update the dependencies, and fix what breaks", days: "1", at: "02:00" });
	const { id: links } = addRepeat(hub, project, {
		title: "Look for dead links in the docs",
		days: "12345",
		at: "05:30",
	});
	editRepeat(hub, links, { enabled: false });
	addProject(hub, "/home/ada/code/website", { target: "main" });
	const site = addProject(hub, "/home/ada/code/yard-signs", {
		target: "main",
		setup: "npm ci",
		checks: "npm run lint && npm test",
	});
	hub.db.run(
		`INSERT INTO landings (project, land, state, reason, checks, output, created_at, ended_at)
			VALUES (?, 0, 'failed', 'checks', ?, ?, ?, ?)`,
		site.id,
		commandsOf(site),
		"$ npm ci\nadded 214 packages in 6s\n$ npm run lint && npm test\n\nsrc/fonts.test.ts\n  x loads the fonts\n    getaddrinfo EAI_AGAIN fonts.example.com\n\n1 failed, 41 passed\n\nThe checks failed with exit code 1.\n",
		minutesAgo(3),
		minutesAgo(2),
	);
}
