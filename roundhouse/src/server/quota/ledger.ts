import type { Decision, RunRequest, Usage } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import { type Cost, costOf } from "../../shared/price.ts";
import type { Hub } from "../hub.ts";

export type Entry = {
	request: RunRequest;
	decision: Decision;
	model: Model;
	usage: Usage;
	firstMs: number | null;
	totalMs: number;
	status: "ok" | "error" | "stopped";
	error?: string;
};

/** Writes down a finished call. Returns the row's id and the cost. */
export function record(hub: Hub, entry: Entry): { id: number } & Cost {
	const { request, decision, model, usage } = entry;
	const { cost, unpriced } = costOf(model, usage);
	const { id } = hub.db.run(
		`INSERT INTO ledger (at, model, provider, who_type, who_id, project, kind, mode, decision,
			input, output, cache_read, cache_write, cost, paid, first_ms, total_ms, status, error, thread, unpriced)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		hub.now().toISOString(),
		model.id,
		model.provider,
		request.who.type,
		request.who.id,
		request.who.project ?? null,
		decision.kind,
		decision.mode,
		JSON.stringify(decision),
		usage.input,
		usage.output,
		usage.cacheRead,
		usage.cacheWrite,
		cost,
		model.local ? 0 : 1,
		entry.firstMs,
		entry.totalMs,
		entry.status,
		entry.error ?? null,
		request.thread ?? null,
		+unpriced,
	);
	hub.bus.tell("usage", id);
	return { id, cost, unpriced };
}
