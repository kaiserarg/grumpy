import type { Kind } from "../../shared/llm.ts";
import type { Signal } from "../../shared/routing.ts";
import type { Hub } from "../hub.ts";

type Stored = Exclude<Signal, "none"> | "landed" | "failed";
/** How much each signal says, in answers seen. Checks that ran say more than a thumb; asking again says less. */
const worth: Record<Stored, { good: number; bad: number }> = {
	up: { good: 1, bad: 0 },
	down: { good: 0, bad: 1 },
	retry: { good: 0, bad: 0.7 },
	landed: { good: 2, bad: 0 },
	failed: { good: 0, bad: 1.5 },
};
/** Signals that say the same thing in different ways replace each other. */
const replaces: Record<Signal | Stored, Stored[]> = {
	up: ["up", "down", "retry"],
	down: ["up", "down", "retry"],
	none: ["up", "down"],
	retry: ["retry", "down"],
	landed: ["landed", "failed"],
	failed: ["landed", "failed"],
};

/** After this many days what was seen counts half: models change, and so does the work. */
const halfLife = 45;
export const fade = (from: string, now: Date) =>
	0.5 ** (Math.max(0, now.getTime() - Date.parse(from)) / 86_400_000 / halfLife);

type Row = { model: string; kind: Kind };

function add(hub: Hub, row: Row, good: number, bad: number) {
	const now = hub.now();
	const old = hub.db.get<{ good: number; bad: number; updated_at: string }>(
		"SELECT good, bad, updated_at FROM route_stats WHERE model = ? AND kind = ?",
		row.model,
		row.kind,
	);
	const left = old ? fade(old.updated_at, now) : 0;
	hub.db.run(
		`INSERT INTO route_stats (model, kind, good, bad, updated_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (model, kind) DO UPDATE SET good = excluded.good, bad = excluded.bad, updated_at = excluded.updated_at`,
		row.model,
		row.kind,
		Math.max(0, (old?.good ?? 0) * left + good),
		Math.max(0, (old?.bad ?? 0) * left + bad),
		now.toISOString(),
	);
}

function learn(hub: Hub, ledger: number, signal: Signal | Stored, share = 1): boolean {
	return hub.db.tx(() => {
		const row = hub.db.get<{ model: string; kind: Kind | null }>(
			"SELECT model, kind FROM ledger WHERE id = ? AND source = 'hub'",
			ledger,
		);
		if (!row?.kind) return false;
		const about = { model: row.model, kind: row.kind };
		// Take back what this answer said before, as much of it as is left.
		for (const old of replaces[signal]) {
			const given = hub.db.get<{ id: number; weight: number; at: string }>(
				"SELECT id, weight, at FROM route_feedback WHERE ledger = ? AND signal = ?",
				ledger,
				old,
			);
			if (!given) continue;
			const left = given.weight * fade(given.at, hub.now());
			add(hub, about, -worth[old].good * left, -worth[old].bad * left);
			hub.db.run("DELETE FROM route_feedback WHERE id = ?", given.id);
		}
		if (signal === "none") return true;
		add(hub, about, worth[signal].good * share, worth[signal].bad * share);
		hub.db.run(
			"INSERT INTO route_feedback (ledger, signal, weight, at) VALUES (?, ?, ?, ?)",
			ledger,
			signal,
			share,
			hub.now().toISOString(),
		);
		return true;
	});
}

/** This answer was another kind of work than it was taken for, so what was said about it moves there. */
export function moveFeedback(hub: Hub, ledger: number, kind: Kind) {
	hub.db.tx(() => {
		const row = hub.db.get<{ model: string; kind: Kind | null }>(
			"SELECT model, kind FROM ledger WHERE id = ? AND source = 'hub'",
			ledger,
		);
		if (!row?.kind || row.kind === kind) return;
		for (const given of hub.db.all<{ signal: Stored; weight: number; at: string }>(
			"SELECT signal, weight, at FROM route_feedback WHERE ledger = ?",
			ledger,
		)) {
			const left = given.weight * fade(given.at, hub.now());
			const { good, bad } = worth[given.signal];
			add(hub, { model: row.model, kind: row.kind }, -good * left, -bad * left);
			add(hub, { model: row.model, kind }, good * left, bad * left);
		}
		hub.db.run("UPDATE ledger SET kind = ? WHERE id = ?", kind, ledger);
	});
	hub.bus.tell("usage");
}

/** What a person thought of the answer in this ledger row. False when there is no such answer. */
export function feedback(hub: Hub, ledger: number, signal: Signal): boolean {
	return learn(hub, ledger, signal);
}

/** Whether what an agent's run made passed its checks. Credits every model that worked on it, by its share of the steps. */
export function outcome(hub: Hub, thread: string, result: "landed" | "failed") {
	const rows = hub.db.all<{ last: number; steps: number }>(
		`SELECT max(id) AS last, count(*) AS steps FROM ledger
		WHERE thread = ? AND source = 'hub' AND status = 'ok' AND kind IS NOT NULL GROUP BY model`,
		thread,
	);
	const all = rows.reduce((sum, row) => sum + row.steps, 0);
	for (const row of rows) learn(hub, row.last, result, row.steps / all);
}
