import { type Adapter, ProviderError } from "./adapter.ts";

export const openai: Adapter = {
	// biome-ignore lint/correctness/useYield: not built yet
	async *stream() {
		throw new ProviderError("unknown", "The OpenAI adapter isn't built yet.");
	},
	async list() {
		return [];
	},
};
