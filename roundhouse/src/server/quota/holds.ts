// Room set aside while a request runs, so many at once can't all slip under a hard limit.
import type { Decision, RunRequest } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { estimate } from "./estimate.ts";
import { costOf } from "./ledger.ts";
import { checkQuotas, quotaFor } from "./quotas.ts";

/**
 * Sets aside what this request will probably use, or says which limit has no room for it. Nothing awaits between
 * looking and holding. An answer much longer than the estimate can still end a little over the limit.
 */
export function hold(
	hub: Hub,
	request: RunRequest,
	model: Model,
	{ kind, mode }: Pick<Decision, "kind" | "mode">,
): { id: number } | { out: string; resetsAt: string | null } {
	return hub.db.tx(() => {
		const limit = quotaFor(hub, request, [model], true).get(model.id);
		if (limit?.out) return { out: limit.out, resetsAt: limit.resetsAt };
		const { who } = request;
		const size = estimate(request);
		const { id } = hub.db.run(
			`INSERT INTO quota_holds (at, provider, model, who_type, who_id, project, kind, mode, input, output, cost, paid)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			hub.now().toISOString(),
			model.provider,
			model.id,
			who.type,
			who.id,
			who.project ?? null,
			kind,
			mode,
			size.input,
			size.output,
			costOf(model, { ...size, cacheRead: 0, cacheWrite: 0 }),
			+!model.local,
		);
		return { id };
	});
}

/** Gives the room back. `write` puts what was really used into the ledger; both happen or neither. */
export function release<T>(hub: Hub, id: number, write: () => T): T {
	const written = hub.db.tx(() => {
		hub.db.run("DELETE FROM quota_holds WHERE id = ?", id);
		return write();
	});
	checkQuotas(hub);
	return written;
}

/**
 * At start, before any request: what was running when the hub last died was probably charged for, so it goes into
 * the ledger as estimated, and stops holding room.
 */
export function settleHolds(hub: Hub) {
	hub.db.tx(() => {
		hub.db.run(
			`INSERT INTO ledger (at, model, provider, who_type, who_id, project, kind, mode, input, output, cost, paid, status, error)
			SELECT at, model, provider, who_type, who_id, project, kind, mode, input, output, cost, paid, 'stopped',
				'The hub stopped during this request. What it used is an estimate.' FROM quota_holds`,
		);
		hub.db.run("DELETE FROM quota_holds");
	});
}
