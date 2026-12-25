// Projects and tasks in the database, and the rules that hold whatever happens around them.

import { basename } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import type { z } from "zod";
import {
	type Landing,
	type LandingState,
	type Move,
	NewTask,
	type Priority,
	type Project,
	type ProjectEdit,
	type ProjectPatch,
	type Run,
	type RunCalls,
	type RunResult,
	type Step,
	type StepRow,
	type Task,
	type TaskDetail,
	type TaskMessage,
	type TaskPatch,
	type TaskState,
	type WorkerName,
} from "../../shared/board.ts";
import type { Mode } from "../../shared/llm.ts";
import { stepLine, whyNot } from "../../shared/task.ts";
import type { Hub } from "../hub.ts";

/** Something the person asked for that can't be done, said so that they can act on it. */
export class Refused extends Error {
	readonly status: 400 | 404 | 409;
	constructor(message: string, status: 400 | 404 | 409 = 409) {
		super(message);
		this.status = status;
	}
}

type ProjectRow = {
	id: string;
	name: string;
	path: string;
	target: string;
	checks: string;
	setup: string;
	brief: string;
	agents: number;
	starts: string;
	worker: WorkerName;
	model: string;
	review: number;
	network: number;
	check_minutes: number;
	mode: Mode | null;
	note: string | null;
	mend: number | null;
	created_at: string;
};
export type TaskRow = {
	id: number;
	project: string;
	number: number;
	title: string;
	done_when: string;
	state: TaskState;
	priority: Priority;
	rank: number;
	stuck: string | null;
	worker: WorkerName | null;
	model: string | null;
	branch: string | null;
	base_sha: string | null;
	landed_sha: string | null;
	made_by: string;
	created_at: string;
	updated_at: string;
	feedback: string | null;
	returned: number;
	failures: number;
	retry_at: string | null;
};
export type RunRow = {
	id: string;
	task: number;
	agent: string;
	worker: WorkerName;
	model: string | null;
	worktree: string | null;
	started_at: string;
	beat_at: string;
	ended_at: string | null;
	result: RunResult | null;
	note: string | null;
	session: string | null;
	tokens: number;
	cost: number;
	unpriced: number;
};
export type LandingRow = {
	id: number;
	project: string;
	task: number | null;
	run: string | null;
	land: number;
	state: LandingState;
	reason: Landing["reason"];
	output: string;
	note: string | null;
	onto: string | null;
	head: string | null;
	sha: string | null;
	checks: string | null;
	created_at: string;
	started_at: string | null;
	ended_at: string | null;
};

const stamp = (hub: Hub) => hub.now().toISOString();

const unlanded =
	"SELECT 1 FROM task_needs n JOIN tasks w ON w.id = n.needs WHERE n.task = t.id AND w.state <> 'landed'";
/** Tasks that wait for a person. A stuck one counts wherever it is, a review once its checks passed. */
export const waitsForPerson = `t.state <> 'landed' AND (t.stuck IS NOT NULL
	OR (t.state = 'review' AND (SELECT l.state FROM landings l WHERE l.task = t.id ORDER BY l.id DESC LIMIT 1) = 'passed')
	OR EXISTS (SELECT 1 FROM approvals a JOIN runs r ON r.id = a.run WHERE r.task = t.id AND r.ended_at IS NULL AND a.state = 'waiting'))`;

/** Why a task is stuck after a person stopped its agent. */
export const stoppedByPerson = "You stopped it. Let it go on when you're ready.";

export function projects(hub: Hub, idle: (id: string) => string | null = () => null): Project[] {
	return hub.db
		.all<ProjectRow>("SELECT * FROM projects ORDER BY created_at, id")
		.map((row) => project(hub, row, idle));
}
export function projectBy(hub: Hub, id: string, idle: (id: string) => string | null = () => null): Project {
	const row = hub.db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", id);
	if (!row) throw new Refused("There is no such project.", 404);
	return project(hub, row, idle);
}
/** The commands that decide whether work passes, as landings remember them. */
export const commandsOf = (project: Pick<ProjectEdit, "setup" | "checks" | "network">) =>
	JSON.stringify([project.setup, project.checks, project.network]);
/** Work that lands was checked as the target became, so it says as much as a trial. Landing nothing checks nothing. */
export const trialOf = (hub: Hub, id: string, commands: string) =>
	hub.db.get<LandingRow>(
		`SELECT * FROM landings WHERE project = ? AND checks = ? AND ((task IS NULL AND land = 0 AND state <> 'stopped')
			OR (state = 'landed' AND sha <> onto)) ORDER BY id DESC LIMIT 1`,
		id,
		commands,
	);

function project(hub: Hub, row: ProjectRow, idle: (id: string) => string | null): Project {
	const counts: Project["counts"] = { idea: 0, ready: 0, working: 0, review: 0, landed: 0 };
	for (const { state, n } of hub.db.all<{ state: TaskState; n: number }>(
		"SELECT state, count(*) AS n FROM tasks WHERE project = ? GROUP BY state",
		row.id,
	)) {
		counts[state] = n;
	}
	const commands = { setup: row.setup, checks: row.checks, network: row.network === 1 };
	const trial = trialOf(hub, row.id, commandsOf(commands));
	return {
		id: row.id,
		name: row.name,
		path: row.path,
		target: row.target,
		checks: row.checks,
		setup: row.setup,
		brief: row.brief,
		agents: row.agents,
		starts: row.starts,
		worker: row.worker,
		model: row.model,
		review: row.review === 1,
		network: row.network === 1,
		checkMinutes: row.check_minutes,
		mode: row.mode,
		createdAt: row.created_at,
		note: row.note,
		idle: idle(row.id),
		trial: trial ? landing(trial) : null,
		mend:
			trial?.state === "failed" && row.mend !== null
				? (hub.db.get<{ number: number }>(
						"SELECT number FROM tasks WHERE id = ? AND state IN ('ready', 'working', 'review')",
						row.mend,
					)?.number ?? null)
				: null,
		counts,
		needsYou: hub.db.get<{ n: number }>(
			`SELECT count(*) AS n FROM tasks t WHERE t.project = ? AND ${waitsForPerson}`,
			row.id,
		)!.n,
	};
}

export function addProject(
	hub: Hub,
	path: string,
	edit: ProjectPatch & Pick<ProjectEdit, "target">,
): Project {
	if (hub.db.get("SELECT 1 FROM projects WHERE path = ?", path)) {
		throw new Refused("This folder is on the board already.");
	}
	const name = edit.name ?? basename(path);
	const slug =
		name
			.normalize("NFKD")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "project";
	// /board/overview is a page of its own.
	const taken = (id: string) =>
		id === "overview" || hub.db.get("SELECT 1 FROM projects WHERE id = ?", id) !== undefined;
	let id = slug;
	for (let next = 2; taken(id); next++) id = `${slug}-${next}`;
	hub.db.tx(() => {
		hub.db.run(
			"INSERT INTO projects (id, name, path, target, created_at) VALUES (?, ?, ?, ?, ?)",
			id,
			name,
			path,
			edit.target,
			stamp(hub),
		);
		editProject(hub, id, edit);
	});
	return projectBy(hub, id);
}

const columns = {
	name: "name",
	target: "target",
	checks: "checks",
	setup: "setup",
	brief: "brief",
	agents: "agents",
	starts: "starts",
	worker: "worker",
	model: "model",
	review: "review",
	network: "network",
	checkMinutes: "check_minutes",
	mode: "mode",
} as const satisfies Record<keyof ProjectEdit, string>;

export function editProject(hub: Hub, id: string, patch: ProjectPatch) {
	projectBy(hub, id);
	hub.db.tx(() => {
		for (const [key, column] of Object.entries(columns) as [keyof ProjectEdit, string][]) {
			const value = patch[key];
			if (value === undefined) continue;
			hub.db.run(
				`UPDATE projects SET ${column} = ? WHERE id = ?`,
				typeof value === "boolean" ? Number(value) : value,
				id,
			);
		}
	});
	hub.bus.tell("projects", id);
}
export function noteProject(hub: Hub, id: string, note: string | null) {
	if (hub.db.run("UPDATE projects SET note = ? WHERE id = ? AND note IS NOT ?", note, id, note).changes) {
		hub.bus.tell("projects", id);
	}
}

const run = (row: RunRow): Run => ({
	id: row.id,
	task: row.task,
	agent: row.agent,
	worker: row.worker,
	model: row.model,
	startedAt: row.started_at,
	endedAt: row.ended_at,
	result: row.result,
	note: row.note,
	tokens: row.tokens,
	cost: row.cost,
	unpriced: !!row.unpriced,
});
export const landing = (row: LandingRow): Landing => ({
	id: row.id,
	task: row.task,
	run: row.run,
	land: row.land === 1,
	state: row.state,
	reason: row.reason,
	note: row.note,
	sha: row.sha,
	createdAt: row.created_at,
	startedAt: row.started_at,
	endedAt: row.ended_at,
});

function lastLine(hub: Hub, id: string): string | null {
	for (const { body } of hub.db.all<{ body: string }>(
		"SELECT body FROM run_events WHERE run = ? ORDER BY id DESC LIMIT 20",
		id,
	)) {
		const text = stepLine(JSON.parse(body) as Step);
		if (text) return text;
	}
	return null;
}

function toTasks(hub: Hub, rows: TaskRow[]): Task[] {
	if (!rows.length) return [];
	const project = rows[0]!.project;
	const group = <T extends { task: number | null }>(list: T[]) => {
		const all = new Map<number, T[]>();
		for (const one of list) all.set(one.task!, [...(all.get(one.task!) ?? []), one]);
		return all;
	};
	const one = rows.length === 1 ? rows[0]!.id : null;
	// One task or all of a project: the same questions, asked once for the whole list.
	const [where, value] = one === null ? ["t.project = ?", project] : ["t.id = ?", one];
	const needs = group(
		hub.db.all<{ task: number; needs: number; landed: number }>(
			`SELECT n.task, n.needs, w.state = 'landed' AS landed FROM task_needs n JOIN tasks t ON t.id = n.task
				JOIN tasks w ON w.id = n.needs WHERE ${where} ORDER BY w.number`,
			value!,
		),
	);
	const sums = group(
		hub.db.all<{ task: number; tokens: number; cost: number; unpriced: number }>(
			`SELECT r.task, sum(r.tokens) AS tokens, sum(r.cost) AS cost, max(r.unpriced) AS unpriced FROM runs r JOIN tasks t ON t.id = r.task WHERE ${where} GROUP BY r.task`,
			value!,
		),
	);
	const live = group(
		hub.db.all<RunRow & { approvals: number }>(
			`SELECT r.*, (SELECT count(*) FROM approvals a WHERE a.run = r.id AND a.state = 'waiting') AS approvals
				FROM runs r JOIN tasks t ON t.id = r.task WHERE ${where} AND r.ended_at IS NULL`,
			value!,
		),
	);
	const landings = group(
		hub.db.all<LandingRow>(
			`SELECT l.* FROM landings l JOIN tasks t ON t.id = l.task
				WHERE ${where} AND l.id = (SELECT max(id) FROM landings WHERE task = t.id)`,
			value!,
		),
	);
	return rows.map((row) => {
		const wants = needs.get(row.id) ?? [];
		const now = live.get(row.id)?.[0];
		const newest = landings.get(row.id)?.[0];
		const sum = sums.get(row.id)?.[0];
		return {
			id: row.id,
			project: row.project,
			number: row.number,
			title: row.title,
			doneWhen: row.done_when,
			state: row.state,
			priority: row.priority,
			rank: row.rank,
			stuck: row.stuck,
			worker: row.worker,
			model: row.model,
			branch: row.branch,
			landedSha: row.landed_sha,
			needs: wants.map((want) => want.needs),
			waitsFor: wants.filter((want) => !want.landed).map((want) => want.needs),
			madeBy: row.made_by,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			retryAt: row.retry_at,
			run: now ? { ...run(now), last: lastLine(hub, now.id) } : null,
			landing: newest ? landing(newest) : null,
			approvals: now?.approvals ?? 0,
			tokens: sum?.tokens ?? 0,
			cost: sum?.cost ?? 0,
			unpriced: !!sum?.unpriced,
		};
	});
}

/** In the order of the columns, and in each the order agents claim in. */
export function tasks(hub: Hub, project: string): Task[] {
	projectBy(hub, project);
	return toTasks(
		hub,
		hub.db.all<TaskRow>("SELECT * FROM tasks WHERE project = ? ORDER BY rank, id", project),
	);
}
export function taskRow(hub: Hub, id: number): TaskRow {
	const row = hub.db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", id);
	if (!row) throw new Refused("There is no such task.", 404);
	return row;
}
export const taskBy = (hub: Hub, id: number): Task => toTasks(hub, [taskRow(hub, id)])[0]!;
export function taskNumber(hub: Hub, project: string, number: number): Task {
	const row = hub.db.get<TaskRow>("SELECT * FROM tasks WHERE project = ? AND number = ?", project, number);
	if (!row) throw new Refused("There is no such task.", 404);
	return toTasks(hub, [row])[0]!;
}
const runsOf = (hub: Hub, task: number) =>
	hub.db.all<RunRow>("SELECT * FROM runs WHERE task = ? ORDER BY started_at DESC, rowid DESC", task).map(run);
const callsOf = (hub: Hub, task: number) =>
	hub.db.all<RunCalls>(
		`SELECT r.id AS run, l.model, count(*) AS calls FROM runs r JOIN ledger l ON l.thread = r.id
		WHERE r.task = ? GROUP BY r.id, l.model ORDER BY calls DESC, l.model`,
		task,
	);
const landingsOf = (hub: Hub, task: number) =>
	hub.db.all<LandingRow>("SELECT * FROM landings WHERE task = ? ORDER BY id DESC", task).map(landing);
const messagesOf = (hub: Hub, task: number) =>
	hub.db.all<TaskMessage>(
		'SELECT id, sender AS "from", receiver AS "to", text, at FROM agent_messages WHERE task = ? ORDER BY id',
		task,
	);
export const detailOf = (hub: Hub, task: Task): TaskDetail => ({
	task,
	runs: runsOf(hub, task.id),
	calls: callsOf(hub, task.id),
	landings: landingsOf(hub, task.id),
	messages: messagesOf(hub, task.id),
});
export function steps(
	hub: Hub,
	id: string,
	after: number,
	limit: number,
): { steps: StepRow[]; more: boolean } {
	const rows = hub.db.all<{ id: number; run: string; at: string; body: string }>(
		"SELECT id, run, at, body FROM run_events WHERE run = ? AND id > ? ORDER BY id LIMIT ?",
		id,
		after,
		limit + 1,
	);
	return {
		steps: rows.slice(0, limit).map(({ body, ...row }) => ({ ...row, step: JSON.parse(body) as Step })),
		more: rows.length > limit,
	};
}

/** A rank in front of `before`, or at the end of the column. */
function rankAt(
	hub: Hub,
	project: string,
	state: TaskState,
	before: number | null,
	self: number | null,
): number {
	const column = () =>
		hub.db.all<{ id: number; rank: number }>(
			"SELECT id, rank FROM tasks WHERE project = ? AND state = ? AND id IS NOT ? ORDER BY rank, id",
			project,
			state,
			self,
		);
	let list = column();
	const place = before === null ? list.length : list.findIndex((one) => one.id === before);
	if (place === -1) throw new Refused("That task isn't in this column any more.");
	const next = () => list[place]?.rank;
	const last = () => list[place - 1]?.rank;
	// Halving the same gap runs out of digits after some fifty moves.
	if (next() !== undefined && last() !== undefined && next()! - last()! < 1e-6) {
		for (const [index, one] of list.entries())
			hub.db.run("UPDATE tasks SET rank = ? WHERE id = ?", index * 1024, one.id);
		list = column();
	}
	if (next() === undefined) return (last() ?? 0) + 1024;
	if (last() === undefined) return next()! - 1024;
	return (last()! + next()!) / 2;
}
/** After everything as urgent as this. */
function rankByPriority(
	hub: Hub,
	project: string,
	state: TaskState,
	priority: Priority,
	self: number | null,
) {
	const list = hub.db.all<{ id: number; priority: Priority }>(
		"SELECT id, priority FROM tasks WHERE project = ? AND state = ? AND id IS NOT ? ORDER BY rank, id",
		project,
		state,
		self,
	);
	const after = list.findLastIndex((one) => one.priority <= priority);
	return rankAt(hub, project, state, list[after + 1]?.id ?? null, self);
}

function setNeeds(hub: Hub, task: TaskRow, needs: number[]) {
	hub.db.run("DELETE FROM task_needs WHERE task = ?", task.id);
	for (const id of new Set(needs)) {
		const need = hub.db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", id);
		if (!need || need.project !== task.project)
			throw new Refused("It can only wait for tasks of the same project.", 400);
		const circle = hub.db.get(
			`WITH RECURSIVE down (id) AS (SELECT ? UNION SELECT n.needs FROM task_needs n JOIN down ON n.task = down.id)
				SELECT 1 FROM down WHERE id = ?`,
			id,
			task.id,
		);
		if (circle) {
			throw new Refused(
				id === task.id
					? "A task can't wait for itself."
					: `#${need.number} already waits for #${task.number}, so neither could start.`,
				400,
			);
		}
		hub.db.run("INSERT INTO task_needs (task, needs) VALUES (?, ?)", task.id, id);
	}
}

export function addTask(hub: Hub, project: string, input: z.input<typeof NewTask>, madeBy = "person"): Task {
	const task = NewTask.parse(input);
	projectBy(hub, project);
	const id = hub.db.tx(() => {
		const now = stamp(hub);
		const { number } = hub.db.get<{ number: number }>(
			"SELECT coalesce(max(number), 0) + 1 AS number FROM tasks WHERE project = ?",
			project,
		)!;
		const made = hub.db.run(
			`INSERT INTO tasks (project, number, title, done_when, state, priority, rank, worker, model, made_by, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			project,
			number,
			task.title,
			task.doneWhen,
			task.state,
			task.priority,
			rankByPriority(hub, project, task.state, task.priority, null),
			task.worker,
			task.model,
			madeBy,
			now,
			now,
		);
		setNeeds(hub, taskRow(hub, made.id), task.needs);
		return made.id;
	});
	told(hub, id);
	return taskBy(hub, id);
}

/** A task that makes the checks pass on the target, which nothing can land without. */
export function addMend(hub: Hub, id: string): Task {
	const { trial, mend, checks, target } = projectBy(hub, id);
	if (mend !== null) return taskNumber(hub, id, mend);
	if (trial?.state !== "failed") throw new Refused("The checks don't fail at the moment.");
	const task = addTask(hub, id, {
		title: `Make the checks pass on ${target}`,
		doneWhen: `\`${checks}\` passes. It fails on ${target} as it is, so nothing can land yet. Run it, find out why, and fix the cause. No check or test is removed or weakened to get there.`,
		priority: 1,
	});
	hub.db.run("UPDATE projects SET mend = ? WHERE id = ?", task.id, id);
	hub.bus.tell("projects", id);
	return task;
}

export function editTask(hub: Hub, id: number, patch: TaskPatch) {
	hub.db.tx(() => {
		const task = taskRow(hub, id);
		if (task.state === "landed") throw new Refused("It has landed. Add a new task to change it again.");
		if (patch.needs) setNeeds(hub, task, patch.needs);
		if (patch.title !== undefined) set(hub, id, { title: patch.title });
		if (patch.doneWhen !== undefined) set(hub, id, { done_when: patch.doneWhen });
		if (patch.worker !== undefined) set(hub, id, { worker: patch.worker });
		if (patch.model !== undefined) set(hub, id, { model: patch.model });
		if (patch.priority !== undefined && patch.priority !== task.priority) {
			set(hub, id, {
				priority: patch.priority,
				rank: rankByPriority(hub, task.project, task.state, patch.priority, id),
			});
		}
	});
	told(hub, id);
}

/** Changes a task's row, and says so. Column names come from our own code only. */
export function set(hub: Hub, id: number, values: Partial<Omit<TaskRow, "id" | "project" | "number">>) {
	const names = Object.keys(values);
	hub.db.run(
		`UPDATE tasks SET ${names.map((name) => `${name} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
		...(Object.values(values) as SQLInputValue[]),
		stamp(hub),
		id,
	);
}
export function told(hub: Hub, id: number) {
	const project = hub.db.get<{ project: string }>("SELECT project FROM tasks WHERE id = ?", id)?.project;
	hub.bus.tell("tasks", id, { project });
}

/** Puts a task in a column without asking whether a person may: the board's own moves. */
export function place(hub: Hub, id: number, state: TaskState, more: Partial<TaskRow> = {}) {
	const task = taskRow(hub, id);
	const first = hub.db.get<{ id: number }>(
		"SELECT id FROM tasks WHERE project = ? AND state = ? AND id <> ? ORDER BY rank, id LIMIT 1",
		task.project,
		state,
		id,
	);
	// What landed last is on top. What comes back to Ready goes first, because it was first before.
	const top = state === "landed" || state === "ready";
	const rank =
		task.state === state ? task.rank : rankAt(hub, task.project, state, top ? (first?.id ?? null) : null, id);
	set(hub, id, { ...more, state, rank });
	told(hub, id);
}

/** A person's move in or between the columns where nothing else has to happen. */
export function reorder(hub: Hub, id: number, move: Move) {
	hub.db.tx(() => {
		const task = taskBy(hub, id);
		const no = whyNot(task, move.state);
		if (no) throw new Refused(no);
		if (move.before === id || (move.before === undefined && task.state === move.state)) return;
		const rank =
			move.before === undefined
				? rankByPriority(hub, task.project, move.state, task.priority, id)
				: rankAt(hub, task.project, move.state, move.before, id);
		set(hub, id, { state: move.state, rank });
	});
	told(hub, id);
}

/** Ready, not stuck, with everything it needs landed, in the order agents take them. */
export const claimable = (hub: Hub, project: string) =>
	hub.db.all<TaskRow>(
		`SELECT * FROM tasks t WHERE t.project = ? AND t.state = 'ready' AND t.stuck IS NULL
			AND (t.retry_at IS NULL OR t.retry_at <= ?) AND NOT EXISTS (${unlanded}) ORDER BY t.rank, t.id`,
		project,
		stamp(hub),
	);
