// Tasks that come back: "update the dependencies every Monday at 02:00".
import type { TaskState } from "../../shared/board.ts";
import type { NewRepeat, Repeat, RepeatEdit } from "../../shared/repeats.ts";
import type { Hub } from "../hub.ts";
import { timeZone } from "../quota/quotas.ts";
import { nextAt } from "../quota/windows.ts";
import { boardOf } from "./board.ts";
import { addTask, projectBy, Refused } from "./store.ts";

type Row = {
	id: number;
	project: string;
	title: string;
	done_when: string;
	days: string;
	at: string;
	enabled: number;
	next_at: string;
	last_task: number | null;
	number: number | null;
	state: TaskState | null;
};
const select = "SELECT r.*, t.number, t.state FROM repeats r LEFT JOIN tasks t ON t.id = r.last_task";

const shown = (row: Row): Repeat => ({
	id: row.id,
	project: row.project,
	title: row.title,
	doneWhen: row.done_when,
	days: row.days,
	at: row.at,
	enabled: row.enabled === 1,
	nextAt: row.next_at,
	last: row.number === null || row.state === null ? null : { number: row.number, state: row.state },
});
const byId = (hub: Hub, id: number) => {
	const row = hub.db.get<Row>(`${select} WHERE r.id = ?`, id);
	if (!row) throw new Refused("That was removed already.", 404);
	return row;
};
const next = (hub: Hub, days: string, at: string) =>
	new Date(nextAt(days, at, hub.now().getTime(), timeZone(hub))).toISOString();

export const repeats = (hub: Hub, project: string): Repeat[] =>
	hub.db.all<Row>(`${select} WHERE r.project = ? ORDER BY r.id`, project).map(shown);

export function addRepeat(hub: Hub, project: string, edit: NewRepeat): Repeat {
	projectBy(hub, project);
	const { id } = hub.db.run(
		"INSERT INTO repeats (project, title, done_when, days, at, enabled, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		project,
		edit.title,
		edit.doneWhen ?? "",
		edit.days,
		edit.at,
		Number(edit.enabled ?? true),
		next(hub, edit.days, edit.at),
		hub.now().toISOString(),
	);
	hub.bus.tell("projects", project);
	return shown(byId(hub, id));
}

export function editRepeat(hub: Hub, id: number, edit: RepeatEdit): Repeat {
	const row = byId(hub, id);
	const days = edit.days ?? row.days;
	const at = edit.at ?? row.at;
	hub.db.run(
		"UPDATE repeats SET title = ?, done_when = ?, days = ?, at = ?, enabled = ?, next_at = ? WHERE id = ?",
		edit.title ?? row.title,
		edit.doneWhen ?? row.done_when,
		days,
		at,
		Number(edit.enabled ?? row.enabled === 1),
		// Always from now, so that one that was off for a month doesn't start the moment it is turned on.
		next(hub, days, at),
		id,
	);
	hub.bus.tell("projects", row.project);
	return shown(byId(hub, id));
}

export function removeRepeat(hub: Hub, id: number) {
	const { project } = byId(hub, id);
	hub.db.run("DELETE FROM repeats WHERE id = ?", id);
	hub.bus.tell("projects", project);
}

const unfinished = (row: Row) => row.state !== null && row.state !== "landed";

function make(hub: Hub, row: Row) {
	const task = addTask(hub, row.project, { title: row.title, doneWhen: row.done_when }, "repeat");
	hub.db.run("UPDATE repeats SET last_task = ? WHERE id = ?", task.id, row.id);
	hub.bus.tell("projects", row.project);
}

/** A person doesn't want to wait for its time. That stays as it is. */
export function repeatNow(hub: Hub, id: number): Repeat {
	const row = byId(hub, id);
	if (unfinished(row)) throw new Refused(`#${row.number}, the one from last time, isn't finished.`);
	hub.db.tx(() => make(hub, row));
	boardOf(hub).kick();
	return shown(byId(hub, id));
}

/**
 * Makes the tasks that are due. One time that passed while the hub was off is caught up on, however many there were.
 * When the last one isn't finished, this time is left out: a pile of the same task helps nobody.
 */
export function makeDue(hub: Hub) {
	let made = false;
	const now = hub.now().toISOString();
	for (const row of hub.db.all<Row>(`${select} WHERE r.enabled = 1 AND r.next_at <= ?`, now)) {
		hub.db.tx(() => {
			// Another hub on the same data may have been first.
			const mine = hub.db.run(
				"UPDATE repeats SET next_at = ? WHERE id = ? AND next_at = ?",
				next(hub, row.days, row.at),
				row.id,
				row.next_at,
			).changes;
			if (!mine) return;
			if (unfinished(row)) return hub.bus.tell("projects", row.project);
			make(hub, row);
			made = true;
		});
	}
	if (made) boardOf(hub).kick();
}

export function startRepeats(hub: Hub) {
	const turn = () => {
		try {
			makeDue(hub);
		} catch (error) {
			console.error("Repeating tasks:", error);
		}
	};
	const timer = setInterval(turn, 20_000);
	timer.unref();
	hub.onClose(() => clearInterval(timer));
	turn();
}
