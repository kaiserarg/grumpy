// Room set aside while a request runs, so many at once can't all slip under a hard limit.
import type { Decision, RunRequest } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { estimate } from "./estimate.ts";
import { checkQuotas, needOf, quotaFor, type Room, roomFor } from "./quotas.ts";

export type Hold = {
	id: number;
	/** The most tokens this answer may have, with all that is left. Infinite when no hard limit applies. */
	most: number;
	/**
	 * Call as the answer gets longer, with its tokens so far. Sets more aside, so that others see it, and says which
	 * limit is used up when there is no room for that much.
	 */
	grow(written: number): Room["full"] | null;
};
const step = 1000;
/** What the provider has written by the time we say stop is paid for as well, so stop this many tokens early. */
const margin = 64;

/**
 * Sets aside what this request will probably use, or says which limit has no room for it. Nothing awaits between
 * looking and holding. A limit can still be passed by what only the provider knows: when it counts more tokens in the
 * prompt than we guess, and by thinking that it doesn't show, up to `most` for each request that runs at that moment.
 */
export function hold(
	hub: Hub,
	request: RunRequest,
	model: Model,
	{ kind, mode }: Pick<Decision, "kind" | "mode">,
): Hold | { out: string; resetsAt: string | null } {
	return hub.db.tx(() => {
		const limit = quotaFor(hub, request, [model], true).get(model.id);
		if (limit?.out) return { out: limit.out, resetsAt: limit.resetsAt };
		const { who } = request;
		const size = estimate(request);
		const { cost, unpriced } = needOf(model, size);
		const { id } = hub.db.run(
			`INSERT INTO quota_holds (at, provider, model, who_type, who_id, project, kind, mode, input, output, cost, paid, unpriced)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
			cost,
			+!model.local,
			+unpriced,
		);
		let held = size.output;
		const more = (output: number) => {
			held += output;
			hub.db.run(
				"UPDATE quota_holds SET output = ?, cost = ? WHERE id = ?",
				held,
				needOf(model, { input: size.input, output: held }).cost,
				id,
			);
		};
		return {
			id,
			most: size.output + roomFor(hub, request, model, size.input).tokens,
			grow: (written) => {
				const output = written + margin;
				if (output <= held) return null;
				return hub.db.tx(() => {
					const { tokens, full } = roomFor(hub, request, model, size.input);
					// The last bit of room is given out as it is, so an answer isn't cut while there is some.
					const next = Math.min(tokens, Math.max(step, output - held));
					if (held + next < output) return full;
					more(next === Number.POSITIVE_INFINITY ? step : next);
					return null;
				});
			},
		};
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
			`INSERT INTO ledger (at, model, provider, who_type, who_id, project, kind, mode, input, output, cost, paid, unpriced,
				status, error)
			SELECT at, model, provider, who_type, who_id, project, kind, mode, input, output, cost, paid, unpriced,
				'stopped', 'The hub stopped during this request. What it used is an estimate.' FROM quota_holds`,
		);
		hub.db.run("DELETE FROM quota_holds");
	});
}
