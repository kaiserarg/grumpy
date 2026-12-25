import type { ErrorCode } from "../../shared/llm.ts";
import type { Hub } from "../hub.ts";
import { ProviderError } from "../providers/adapter.ts";

// Models and providers that just failed are left alone for a while. In memory on purpose: after a restart, try again.
type Rest = { until: number; fails: number };
const rests = new WeakMap<Hub, Map<string, Rest>>();
const of = (hub: Hub) => {
	let map = rests.get(hub);
	if (!map) {
		map = new Map();
		rests.set(hub, map);
	}
	return map;
};

/** Whose fault it is: the whole provider's, or only this model's. The rest are the request's own. */
const blame: Partial<Record<ErrorCode, "provider" | "model">> = {
	auth: "provider",
	unreachable: "provider",
	rate_limit: "model",
	overloaded: "model",
	timeout: "model",
	unknown: "model",
};
const shortest = 15_000;
const longest = 15 * 60_000;

/** Call when a model failed: it rests until the provider said to come back, or twice as long as the last time. */
export function failed(hub: Hub, model: { id: string; provider: string }, problem: unknown) {
	const code = problem instanceof ProviderError ? problem.code : "unknown";
	// Each model on our own engines has a server of its own, so one that is down says nothing about the others.
	const whose = blame[code] && model.provider === "engine" ? "model" : blame[code];
	if (!whose) return;
	const key = whose === "provider" ? `provider:${model.provider}` : model.id;
	const now = hub.now().getTime();
	const fails = (of(hub).get(key)?.fails ?? 0) + 1;
	const said = problem instanceof ProviderError ? problem.retryAt?.getTime() : undefined;
	// A provider's own time is believed up to a day, in case its clock or ours is wrong.
	const until = said
		? Math.min(said, now + 24 * 3_600_000)
		: now + Math.min(longest, shortest * 2 ** (fails - 1));
	of(hub).set(key, { until, fails });
}

/** Call when a model answered. */
export function recovered(hub: Hub, model: { id: string; provider: string }) {
	of(hub).delete(model.id);
	of(hub).delete(`provider:${model.provider}`);
}

/** Call when a check got through to the provider. A model that was busy keeps its rest. */
export const reached = (hub: Hub, provider: string) => void of(hub).delete(`provider:${provider}`);

/** Forgets the failures of a provider and all its models: it has a new key. */
export function wake(hub: Hub, provider: string) {
	for (const key of of(hub).keys())
		if (key === `provider:${provider}` || key.startsWith(`${provider}/`)) of(hub).delete(key);
}

/** Until when to leave this model alone, or null. */
export function restUntil(hub: Hub, model: { id: string; provider: string }): string | null {
	const until = Math.max(
		of(hub).get(model.id)?.until ?? 0,
		of(hub).get(`provider:${model.provider}`)?.until ?? 0,
	);
	return until > hub.now().getTime() ? new Date(until).toISOString() : null;
}
