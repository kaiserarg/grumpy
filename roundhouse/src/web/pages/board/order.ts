// Where cards go. Apart from the page, so it can be tested without one.
import type { Task, TaskState } from "../../../shared/board.ts";

/** Landed tasks: the newest first. Everywhere else the order is the one agents take them in. */
export const byRank = (a: Task, b: Task) =>
	a.state === "landed"
		? b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id
		: a.rank - b.rank || a.id - b.id;

export const needsPerson = (task: Task) =>
	task.approvals > 0 ||
	!!task.stuck ||
	(task.state === "review" &&
		(task.landing === null || !["waiting", "checking"].includes(task.landing.state)));

/** The tasks after `id` moves to `state`, in front of `before`; null or left out: last. */
export function placed(tasks: Task[], id: number, state: TaskState, before?: number | null): Task[] {
	const moved = tasks.find((task) => task.id === id);
	if (!moved) return tasks;
	const others = tasks.filter((task) => task.state === state && task.id !== id).sort(byRank);
	const at = before == null ? others.length : others.findIndex((task) => task.id === before);
	const index = at < 0 ? others.length : at;
	const above = others[index - 1]?.rank;
	const below = others[index]?.rank;
	const rank = above === undefined ? (below ?? 0) - 1 : below === undefined ? above + 1 : (above + below) / 2;
	return tasks.map((task) =>
		task.id === id ? { ...task, state, rank, updatedAt: new Date().toISOString() } : task,
	);
}

/** The task a dropped card goes in front of, or null for last. */
export function beforeOf(
	list: Task[],
	target: { key: number; dropPosition: "before" | "after" | "on" },
	moved: number,
): number | null {
	const rest = list.filter((task) => task.id !== moved);
	const index = rest.findIndex((task) => task.id === target.key);
	// Dropped next to itself: it stays where it is.
	if (index < 0) {
		const own = list.findIndex((task) => task.id === moved);
		return list[own + 1]?.id ?? null;
	}
	return (target.dropPosition === "after" ? rest[index + 1]?.id : rest[index]!.id) ?? null;
}
