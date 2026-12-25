import type { Decision, RunRequest, Usage } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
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

/** Dollars. A price we don't know counts as 0, and the page says so. */
export function costOf(model: Model, usage: Usage): number {
	const { input, output, cacheRead, cacheWrite } = model.price;
	return (
		((input ?? 0) * usage.input +
			(output ?? 0) * usage.output +
			(cacheRead ?? input ?? 0) * usage.cacheRead +
			(cacheWrite ?? input ?? 0) * usage.cacheWrite) /
		1e6
	);
}

/** Writes down a finished call. Returns the row's id and the cost. */
export function record(hub: Hub, entry: Entry): { id: number; cost: number } {
	const { request, decision, model, usage } = entry;
	const cost = costOf(model, usage);
	const { id } = hub.db.run(
		`INSERT INTO ledger (at, model, provider, who_type, who_id, project, kind, mode, decision,
			input, output, cache_read, cache_write, cost, paid, first_ms, total_ms, status, error, thread)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
	);
	hub.bus.tell("usage", id);
	return { id, cost };
}
