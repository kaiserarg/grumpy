import type { Model, ModelEdits, Provider } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import type { Target } from "./adapter.ts";

export type ProviderRow = {
	id: string;
	name: string;
	protocol: "anthropic" | "openai";
	base_url: string;
	local: number;
	needs_key: number;
	enabled: number;
	key_sealed: string | null;
	health: Provider["health"];
	health_note: string | null;
	checked_at: string | null;
};
type ModelRow = {
	id: string;
	provider: string;
	name: string;
	label: string;
	context: number;
	max_output: number | null;
	images: number;
	tools: number;
	thinking: number;
	price_input: number | null;
	price_output: number | null;
	price_cache_read: number | null;
	price_cache_write: number | null;
	tier: number;
	enabled: number;
	edited: number;
	long_price: string | null;
	local: number;
};

export function providers(hub: Hub): Provider[] {
	return hub.db.all<ProviderRow>("SELECT * FROM providers ORDER BY local, name").map((row) => ({
		id: row.id,
		name: row.name,
		protocol: row.protocol,
		baseUrl: row.base_url,
		local: !!row.local,
		hasKey: row.key_sealed !== null,
		needsKey: !!row.needs_key,
		enabled: !!row.enabled,
		health: row.health,
		healthNote: row.health_note,
		checkedAt: row.checked_at,
	}));
}

const toModel = (row: ModelRow): Model => ({
	id: row.id,
	provider: row.provider,
	name: row.name,
	label: row.label,
	context: row.context,
	maxOutput: row.max_output,
	images: !!row.images,
	tools: !!row.tools,
	thinking: !!row.thinking,
	price: {
		input: row.price_input,
		output: row.price_output,
		cacheRead: row.price_cache_read,
		cacheWrite: row.price_cache_write,
	},
	...(row.long_price ? { longPrice: JSON.parse(row.long_price) } : {}),
	tier: row.tier,
	local: !!row.local,
	enabled: !!row.enabled,
	edited: !!row.edited,
});

/** Every model there is, also the ones turned off. */
export function models(hub: Hub): Model[] {
	return hub.db
		.all<ModelRow>(
			"SELECT m.*, p.local FROM models m JOIN providers p ON p.id = m.provider WHERE m.hidden = 0 ORDER BY m.provider, m.label",
		)
		.map(toModel);
}

type Found = Omit<Model, "local">;

/** What was found, with a person's changes on top. A price they set counts for prompts of any length. */
function withEdits(found: Found, edits: ModelEdits): Found {
	const { price, ...rest } = edits;
	return {
		...found,
		...rest,
		price: { ...found.price, ...price },
		longPrice: price ? undefined : found.longPrice,
		edited: found.edited || Object.keys(edits).some((field) => field !== "enabled"),
	};
}

/** Keeps what was found about a model. What a person changed stays: use editModel for their changes. */
export function saveModel(hub: Hub, found: Found) {
	const row = hub.db.get<{ edits: string }>("SELECT edits FROM models WHERE id = ?", found.id);
	const model = withEdits(found, JSON.parse(row?.edits ?? "{}"));
	hub.db.run(
		`INSERT INTO models (id, provider, name, label, context, max_output, images, tools, thinking,
			price_input, price_output, price_cache_read, price_cache_write, long_price, tier, enabled, edited, seen_at, found)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET label = excluded.label, context = excluded.context, max_output = excluded.max_output,
			images = excluded.images, tools = excluded.tools, thinking = excluded.thinking, price_input = excluded.price_input,
			price_output = excluded.price_output, price_cache_read = excluded.price_cache_read,
			price_cache_write = excluded.price_cache_write, long_price = excluded.long_price, tier = excluded.tier,
			enabled = excluded.enabled, edited = excluded.edited, seen_at = excluded.seen_at, found = excluded.found, hidden = 0`,
		model.id,
		model.provider,
		model.name,
		model.label,
		model.context,
		model.maxOutput,
		+model.images,
		+model.tools,
		+model.thinking,
		model.price.input,
		model.price.output,
		model.price.cacheRead,
		model.price.cacheWrite,
		model.longPrice?.length ? JSON.stringify(model.longPrice) : null,
		model.tier,
		+model.enabled,
		+model.edited,
		hub.now().toISOString(),
		JSON.stringify(found),
	);
}

/** A person's changes. With `null`, back to what was found, except whether it is on. Undefined when there is no such model. */
export function editModel(hub: Hub, id: string, change: ModelEdits | null): Model | undefined {
	return hub.db.tx(() => {
		const row = hub.db.get<{ edits: string; found: string | null; seen_at: string }>(
			"SELECT edits, found, seen_at FROM models WHERE id = ? AND hidden = 0",
			id,
		);
		if (!row?.found) return undefined;
		const old = JSON.parse(row.edits) as ModelEdits;
		const edits: ModelEdits = change
			? { ...old, ...change, ...(change.price ? { price: { ...old.price, ...change.price } } : {}) }
			: old.enabled === undefined
				? {}
				: { enabled: old.enabled };
		hub.db.run("UPDATE models SET edits = ? WHERE id = ?", JSON.stringify(edits), id);
		saveModel(hub, JSON.parse(row.found));
		hub.db.run("UPDATE models SET seen_at = ? WHERE id = ?", row.seen_at, id);
		return models(hub).find((model) => model.id === id);
	});
}

/** The provider and its key, for making a call. Only dispatch and health checks need this. */
export function target(hub: Hub, model: Model): Target & { protocol: "anthropic" | "openai" } {
	return {
		...address(hub, hub.db.get("SELECT * FROM providers WHERE id = ?", model.provider)!),
		name: model.name,
		maxOutput: model.maxOutput,
	};
}

/** The same without a model, for asking what a provider has. */
export function address(
	hub: Hub,
	row: ProviderRow,
): Omit<Target, "name"> & { protocol: "anthropic" | "openai" } {
	return {
		provider: row.id,
		called: row.name,
		protocol: row.protocol,
		baseUrl: row.base_url,
		key: row.key_sealed ? hub.secrets.open(row.key_sealed, `provider:${row.id}`) : null,
		local: !!row.local,
	};
}
