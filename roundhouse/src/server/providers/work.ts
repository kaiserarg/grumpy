import type { ModelWork } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";

const median = (numbers: number[]) => {
	const sorted = numbers.sort((a, b) => a - b);
	return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : null;
};

/** How each model did here in the last 30 days, and which one was used last. */
export function work(hub: Hub): {
	models: Record<string, ModelWork>;
	last: { model: string; at: string } | null;
} {
	const since = new Date(hub.now().getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
	// Enough for a steady middle, and quick however long the ledger gets.
	const rows = hub.db.all<{
		model: string;
		at: string;
		output: number;
		first: number | null;
		total: number | null;
	}>(
		`SELECT model, at, output, first_ms AS first, total_ms AS total FROM ledger
		WHERE at > ? AND source = 'hub' AND status = 'ok' ORDER BY id DESC LIMIT 5000`,
		since,
	);
	const thumbs = hub.db.all<{ model: string; signal: string; count: number }>(
		`SELECT l.model, f.signal, COUNT(*) AS count FROM route_feedback f JOIN ledger l ON l.id = f.ledger
		WHERE f.signal IN ('up', 'down') GROUP BY l.model, f.signal`,
	);
	const models: Record<string, ModelWork> = {};
	const of = (model: string) =>
		(models[model] ??= { answers: 0, firstMs: null, perSecond: null, up: 0, down: 0 });
	for (const [model, all] of Map.groupBy(rows, (row) => row.model)) {
		const mine = of(model);
		mine.answers = all.length;
		mine.firstMs = median(all.flatMap((row) => (row.first === null ? [] : [row.first])));
		mine.perSecond = median(
			all.flatMap(({ output, first, total }) =>
				// A few words say little about speed.
				first !== null && total !== null && output >= 20 && total > first
					? [(output / (total - first)) * 1000]
					: [],
			),
		);
	}
	for (const { model, signal, count } of thumbs) of(model)[signal as "up" | "down"] = count;
	return { models, last: rows[0] ? { model: rows[0].model, at: rows[0].at } : null };
}
