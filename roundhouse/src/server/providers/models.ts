import type { Model, Provider } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import type { Target } from "./adapter.ts";

type ProviderRow = {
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
	tier: row.tier,
	local: !!row.local,
	enabled: !!row.enabled,
	edited: !!row.edited,
});

export function models(hub: Hub): Model[] {
	return hub.db
		.all<ModelRow>(
			"SELECT m.*, p.local FROM models m JOIN providers p ON p.id = m.provider ORDER BY m.provider, m.label",
		)
		.map(toModel);
}

export function saveModel(hub: Hub, model: Omit<Model, "local">) {
	hub.db.run(
		`INSERT INTO models (id, provider, name, label, context, max_output, images, tools, thinking,
			price_input, price_output, price_cache_read, price_cache_write, tier, enabled, edited, seen_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET label = excluded.label, context = excluded.context, max_output = excluded.max_output,
			images = excluded.images, tools = excluded.tools, thinking = excluded.thinking, price_input = excluded.price_input,
			price_output = excluded.price_output, price_cache_read = excluded.price_cache_read,
			price_cache_write = excluded.price_cache_write, tier = excluded.tier, enabled = excluded.enabled,
			edited = excluded.edited, seen_at = excluded.seen_at`,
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
		model.tier,
		+model.enabled,
		+model.edited,
		hub.now().toISOString(),
	);
}

/** The provider and its key, for making a call. Only dispatch and health checks need this. */
export function target(hub: Hub, model: Model): Target & { protocol: "anthropic" | "openai" } {
	const row = hub.db.get<ProviderRow>("SELECT * FROM providers WHERE id = ?", model.provider)!;
	return {
		provider: row.id,
		protocol: row.protocol,
		baseUrl: row.base_url,
		key: row.key_sealed ? hub.secrets.open(row.key_sealed, `provider:${row.id}`) : null,
		name: model.name,
		local: !!row.local,
		maxOutput: model.maxOutput,
	};
}
