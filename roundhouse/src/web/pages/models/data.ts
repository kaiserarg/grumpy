import type { Model, ModelEdits, Provider } from "../../../shared/model.ts";
import { api, read, useLive } from "../../lib/data.ts";
import { short } from "../../lib/words.ts";
import { type State, say } from "../../ui/index.tsx";

export const useModels = () => useLive(["models"], ["models", "providers"], () => read(api.models.$get()));
export const useWork = () => useLive(["models", "work"], ["usage"], () => read(api.models.work.$get()));

export const tabs = ["models", "services", "machine"] as const;
export type Tab = (typeof tabs)[number];
/** A provider's list. Someone may name one "Services", whose address would be the tab's: ids have no "~". */
export const addressOf = (id: string) => `/models/${tabs.includes(id as Tab) ? `~${id}` : id}`;
export const providerAt = (path: string) => path.replace(/^~/, "");

/** For cells: a number, and a small line under what it is about. */
export const num = "text-right whitespace-nowrap";
export const note = "wrap-anywhere text-muted-foreground text-xs/relaxed";

/** Rows whose cells hold words, lamps and buttons: all start on the same line, and buttons don't make them taller. */
export const rows =
	"[&_td]:align-top [&_td_[data-slot=button]]:-my-1 pointer-coarse:[&_td_[data-slot=button]]:my-0";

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

export const longWords = (model: Model) =>
	model.longPrice?.map(
		(one) => `Over ${short(one.over)} tokens: $${price(one.input)} in, $${price(one.output)} out`,
	) ?? [];

export const can = (model: Model) =>
	[model.tools && "tools", model.images && "images", model.thinking && "thinking"]
		.filter(Boolean)
		.join(", ") || "text only";
