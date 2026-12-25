import type { Considered, Kind, Mode } from "../../shared/llm.ts";
import type { Model, Provider } from "../../shared/model.ts";

/** Everything the choice depends on. choose() reads nothing else, so any choice can be replayed in a test. */
export type Facts = {
	kind: Kind;
	mode: Mode;
	/** A named model, or null for "you pick". */
	wanted: string | null;
	avoid: string[];
	needs: { context: number; output: number; images: boolean; tools: boolean; private: boolean };
	/** The model this thread used last, and how many tokens of it are probably cached. */
	last: { model: string; cached: number } | null;
	models: (Model & {
		provider_: Pick<Provider, "enabled" | "health" | "hasKey" | "needsKey" | "name">;
		/** This model at this kind of work: a Beta distribution. */
		stats: { good: number; bad: number };
		speed: { firstMs: number | null; perSecond: number | null };
		/** 0 plenty left, 1 about to run out. `out`: a hard quota is used up. */
		quota: { pressure: number; spare: boolean; out: string | null; resetsAt?: string | null };
		/** Not worth trying before this time, after failures. */
		restUntil: string | null;
	})[];
	now: string;
	/** From 0 to 1, for Thompson sampling. Tests pass a fixed one. */
	random: () => number;
};

/** Best first; the ones that can't take it last, with `out` set. */
export function choose(facts: Facts): { considered: Considered[]; why: string } {
	const considered = facts.models.map((model): Considered => {
		const off = !model.enabled || !model.provider_.enabled;
		const out =
			facts.wanted && model.id !== facts.wanted
				? "Another model was asked for."
				: off
					? "Turned off."
					: (model.quota.out ?? undefined);
		return { model: model.id, score: out ? 0 : model.tier / 3, out };
	});
	considered.sort((a, b) => +!!a.out - +!!b.out || b.score - a.score);
	return { considered, why: "First available model." };
}
