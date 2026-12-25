import { type Adapter, ProviderError } from "./adapter.ts";

export const anthropic: Adapter = {
	// biome-ignore lint/correctness/useYield: not built yet
	async *stream() {
		throw new ProviderError("unknown", "The Anthropic adapter isn't built yet.");
	},
	async list() {
		return [];
	},
};
