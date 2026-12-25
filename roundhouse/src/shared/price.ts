// What a call costs. Pure, and the only place where tokens become dollars.
import type { Usage } from "./llm.ts";
import type { Model } from "./model.ts";

type Priced = Pick<Model, "price" | "longPrice"> & { local?: boolean };

/** `unpriced`: a price that was needed isn't known, so `cost` is only the part that is. */
export type Cost = { cost: number; unpriced: boolean };

/**
 * Dollars per million tokens for a prompt of this length, cached tokens included. Past a threshold the higher prices
 * count for the whole request, its answer too: that is how Anthropic, OpenAI and Google bill it.
 */
export function ratesFor({ price, longPrice }: Priced, prompt: number): Model["price"] {
	let found: NonNullable<Priced["longPrice"]>[number] | undefined;
	for (const one of longPrice ?? []) if (prompt > one.over && one.over >= (found?.over ?? 0)) found = one;
	if (!found) return price;
	// A cache price that isn't listed falls back to the long input price below, never to the lower short one.
	return { ...found, input: found.input ?? price.input, output: found.output ?? price.output };
}

export function costOf(model: Priced, usage: Usage): Cost {
	if (model.local) return { cost: 0, unpriced: false };
	if (usage.charged !== undefined) return { cost: usage.charged, unpriced: false };
	const rates = ratesFor(model, usage.input + usage.cacheRead + usage.cacheWrite);
	const long = usage.longWrite ?? { tokens: 0, times: 0 };
	const parts = [
		[usage.input, rates.input],
		[usage.output, rates.output],
		// Without a price of its own, a cached token costs what any other does.
		[usage.cacheRead, rates.cacheRead ?? rates.input],
		[usage.cacheWrite - long.tokens, rates.cacheWrite ?? rates.input],
		[long.tokens * long.times, rates.input],
	] as const;
	let sum = 0;
	let unpriced = false;
	for (const [tokens, rate] of parts) {
		if (tokens > 0 && rate === null) unpriced = true;
		sum += tokens * (rate ?? 0);
	}
	return { cost: (sum / 1e6) * (usage.times ?? 1) + (usage.fees ?? 0), unpriced };
}
