import type { Model, ModelEdits, ModelWork, Provider } from "../../../shared/model.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { count, duration, money, short } from "../../lib/words.ts";
import { type State, say } from "../../ui/index.tsx";

export const useModels = () => useLive(["models"], ["models", "providers"], () => read(api.models.$get()));
export const useWork = () => useLive(["models", "work"], ["usage"], () => read(api.models.work.$get()));

/** Does something and says what went wrong, or `done`. */
export async function act(work: Promise<unknown>, done?: string) {
	try {
		await work;
		if (done) say(done);
	} catch (error) {
		say(error instanceof Error ? error.message : String(error));
	}
}

export const patchModel = (id: string, json: ModelEdits) =>
	read(api.models.entry[":id{.+}"].$patch({ param: { id: encodeURIComponent(id) }, json }));
export const undoEdits = (id: string) =>
	read(api.models.edits[":id{.+}"].$delete({ param: { id: encodeURIComponent(id) } }));
export const patchProvider = (id: string, json: { enabled?: boolean; name?: string }) =>
	read(api.models.providers[":id"].$patch({ param: { id }, json }));

/** A provider's state, as a lamp. */
export function stateOf(provider: Provider): [State, string] {
	if (provider.needsKey && !provider.hasKey) return ["idle", "No key"];
	if (!provider.enabled) return ["idle", "Turned off"];
	if (provider.health === "ok") return ["go", provider.local ? "Running" : "Working"];
	if (provider.health === "bad_key") return ["halt", "Key refused"];
	if (provider.health === "loading") return ["work", "Loading its model"];
	if (provider.health === "down") return provider.local ? ["idle", "Not running"] : ["halt", "Not answering"];
	return ["idle", "Not checked yet"];
}

/** Dollars per million tokens, with as many digits as it takes. */
export const price = (dollars: number | null) =>
	dollars === null
		? "–"
		: dollars === 0
			? "0"
			: dollars >= 1
				? String(+dollars.toFixed(2))
				: String(+dollars.toPrecision(2));

export function priceWords({ price: { input, output }, local }: Model) {
	if (local) return "Free, it runs here";
	if (input === null || output === null) return "Unknown. Set it with Edit";
	if (input + output === 0) return "Free";
	return `$${price(input)} in, $${price(output)} out per million tokens`;
}
export const longWords = (model: Model) =>
	model.longPrice?.map(
		(one) => `Over ${short(one.over)} tokens: $${price(one.input)} in, $${price(one.output)} out`,
	) ?? [];

export const speedWords = (work: ModelWork | undefined) =>
	[
		work?.perSecond ? `${count(work.perSecond)} tokens a second` : "",
		work?.firstMs ? `first word after ${duration(work.firstMs)}` : "",
	]
		.filter(Boolean)
		.join(", ") || "Not known until it has answered";

export function doesWords(work: ModelWork | undefined) {
	if (!work?.answers && !work?.up && !work?.down) return "Not used yet";
	const answers = `${count(work.answers)} ${work.answers === 1 ? "answer" : "answers"} in 30 days`;
	return work.up + work.down
		? `${answers}. You liked ${work.up} of the ${work.up + work.down} you rated`
		: answers;
}
export const can = (model: Model) =>
	[model.tools && "tools", model.images && "images", model.thinking && "thinking"]
		.filter(Boolean)
		.join(", ") || "text only";
export { money };
