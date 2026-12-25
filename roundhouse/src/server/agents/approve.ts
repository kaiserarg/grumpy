// Commands that wait for a person, on a machine without a sandbox.
import type { Hub } from "../hub.ts";
import { token } from "../secrets.ts";

export type Answer = "yes" | "no" | "always";
export type Approval = {
	id: string;
	run: string;
	command: string;
	why: string | null;
	state: "waiting" | Answer;
	at: string;
	answered_at: string | null;
};
export type Waiting = Approval & { task: number; project: string };

/**
 * Asks once and waits. "always" holds for exactly this command in this project.
 * Resolves false for no, and when `signal` stops the wait. A question outlives a restart: asking again finds it.
 */
export async function approve(
	hub: Hub,
	ask: { run: string; command: string; why?: string; signal: AbortSignal; asked?: (id: string) => void },
): Promise<boolean> {
	const always = hub.db.get(
		`SELECT 1 FROM approvals a JOIN runs r ON r.id = a.run JOIN tasks t ON t.id = r.task
		WHERE a.command = ? AND a.state = 'always'
		AND t.project = (SELECT t2.project FROM runs r2 JOIN tasks t2 ON t2.id = r2.task WHERE r2.id = ?)`,
		ask.command,
		ask.run,
	);
	if (always) return true;
	const open = hub.db.get<{ id: string }>(
		"SELECT id FROM approvals WHERE run = ? AND command = ? AND state = 'waiting'",
		ask.run,
		ask.command,
	);
	const id = open?.id ?? token();
	const state = () => hub.db.get<Approval>("SELECT * FROM approvals WHERE id = ?", id)?.state;
	const signal = AbortSignal.any([ask.signal, hub.closing]);
	if (signal.aborted) return false;
	return new Promise((done) => {
		const finish = (yes: boolean) => {
			signal.removeEventListener("abort", stopped);
			quiet();
			done(yes);
		};
		const stopped = () => {
			// The hub going down is no answer. The run being stopped is.
			if (!hub.closing.aborted) answer(hub, id, "no");
			else finish(false);
		};
		const quiet = hub.bus.listen((event) => {
			if (event.topic !== "approvals" || event.id !== id) return;
			const now = state();
			if (now !== "waiting") finish(now === "yes" || now === "always");
		});
		signal.addEventListener("abort", stopped, { once: true });
		if (!open) {
			hub.db.run(
				"INSERT INTO approvals (id, run, command, why, at) VALUES (?, ?, ?, ?, ?)",
				id,
				ask.run,
				ask.command,
				ask.why ?? null,
				hub.now().toISOString(),
			);
			hub.bus.tell("approvals", id);
		}
		ask.asked?.(id);
	});
}

/** False when it was answered already, or never asked. */
export function answer(hub: Hub, id: string, state: Answer): boolean {
	const { changes } = hub.db.run(
		"UPDATE approvals SET state = ?, answered_at = ? WHERE id = ? AND state = 'waiting'",
		state,
		hub.now().toISOString(),
		id,
	);
	if (changes) hub.bus.tell("approvals", id);
	return changes > 0;
}

/** Questions of runs that are still going, oldest first. */
export const waiting = (hub: Hub): Waiting[] =>
	hub.db.all<Waiting>(
		`SELECT a.*, r.task, t.project FROM approvals a JOIN runs r ON r.id = a.run JOIN tasks t ON t.id = r.task
		WHERE a.state = 'waiting' AND r.ended_at IS NULL ORDER BY a.at`,
	);
