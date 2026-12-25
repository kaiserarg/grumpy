// What is known about models: prices, limits and abilities, from OpenRouter's public list. It needs no key and is
// asked at most once a day. The last answer is kept, and bundled.json is a small copy for the first start.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { knownProviders } from "../../shared/known.ts";
import { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import type { Listed } from "./adapter.ts";
import { saveModel } from "./models.ts";

const address = "https://openrouter.ai/api/v1/models";
const day = 24 * 60 * 60 * 1000;

const Entry = z.object({
	/** OpenRouter's name for it: vendor/model. */
	id: z.string(),
	...Model.pick({
		label: true,
		context: true,
		maxOutput: true,
		images: true,
		tools: true,
		thinking: true,
		price: true,
		longPrice: true,
	}).shape,
	/** The day it came out. */
	since: z.string(),
	/** One of the models its maker is known for now. These start turned on. */
	current: z.boolean(),
});
export type Entry = z.infer<typeof Entry>;
export const Catalog = z.object({ at: z.string(), entries: z.array(Entry) });
export type Catalog = z.infer<typeof Catalog>;

const Prices = z.object({
	prompt: z.coerce.number().optional(),
	completion: z.coerce.number().optional(),
	input_cache_read: z.coerce.number().optional(),
	input_cache_write: z.coerce.number().optional(),
});
const Row = z.object({
	id: z.string().min(1).max(200),
	name: z.string().max(200),
	created: z.number(),
	context_length: z.number().int().positive(),
	architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
	pricing: Prices.extend({
		overrides: z.array(Prices.extend({ min_prompt_tokens: z.number().int().optional() })).nullish(),
	}),
	top_provider: z.object({ max_completion_tokens: z.number().int().positive().nullish() }).nullish(),
	supported_parameters: z.array(z.string()).nullish(),
	alias_target: z.object({ slug: z.string() }).nullish(),
});

const perMillion = (dollars: number | undefined) =>
	dollars === undefined || !Number.isFinite(dollars) || dollars < 0
		? null
		: Math.round(dollars * 1e6 * 1e6) / 1e6;
const prices = (from: z.infer<typeof Prices>) => ({
	input: perMillion(from.prompt),
	output: perMillion(from.completion),
	cacheRead: perMillion(from.input_cache_read),
	cacheWrite: perMillion(from.input_cache_write),
});

/**
 * Reads OpenRouter's list. Rows it can't read are left out, and so is what can't be chatted with through a normal
 * request: batch prices, picture and sound makers, and OpenRouter's own routers (they have no price of their own).
 */
export function readList(raw: unknown): Entry[] {
	const rows = z
		.object({ data: z.array(z.unknown()) })
		.parse(raw)
		.data.flatMap((one) => {
			const row = Row.safeParse(one);
			return row.success ? [row.data] : [];
		});
	const newest = Math.max(...rows.map((row) => row.created));
	// "~vendor/family-latest" points at the newest of each family, so nobody has to keep a list of good models here.
	const latest = new Set(
		rows.flatMap((row) => (row.alias_target && !row.id.includes(":") ? [row.alias_target.slug] : [])),
	);
	return rows
		.filter(
			(row) =>
				!/^~|^openrouter\/|:batch$/.test(row.id) &&
				row.architecture.output_modalities.join() === "text" &&
				(row.pricing.prompt ?? -1) >= 0,
		)
		.map((row) => {
			const can = new Set(row.supported_parameters);
			const long = (row.pricing.overrides ?? []).flatMap((one) =>
				one.min_prompt_tokens ? [{ over: one.min_prompt_tokens, ...prices(one) }] : [],
			);
			return {
				id: row.id,
				label: row.name.replace(/^[^:]{1,40}: /, ""),
				context: row.context_length,
				maxOutput: row.top_provider?.max_completion_tokens ?? null,
				images: row.architecture.input_modalities.includes("image"),
				tools: can.has("tools"),
				thinking: can.has("reasoning"),
				price: prices(row.pricing),
				...(long.length ? { longPrice: long } : {}),
				since: new Date(row.created * 1000).toISOString().slice(0, 10),
				current: latest.has(row.id) && can.has("tools") && newest - row.created < (180 * day) / 1000,
			};
		});
}

let bundled: Catalog | undefined;
export function catalog(hub: Hub): Catalog {
	const saved = hub.db.setting<Catalog | null>("catalog", null);
	if (saved) return saved;
	bundled ??= Catalog.parse(JSON.parse(readFileSync(join(import.meta.dirname, "bundled.json"), "utf8")));
	return bundled;
}

/** Asks for the list again when it is over a day old, or `now`. Throws when that fails; the old one stays. */
export async function refreshCatalog(hub: Hub, now = false): Promise<boolean> {
	const saved = hub.db.setting<Catalog | null>("catalog", null);
	if (!now && saved && hub.now().getTime() - Date.parse(saved.at) < day) return false;
	const answer = await fetch(address, {
		signal: AbortSignal.any([hub.closing, AbortSignal.timeout(30_000)]),
	});
	if (!answer.ok) throw new Error(`OpenRouter's list of models answered ${answer.status}.`);
	const entries = readList(await answer.json());
	// Far fewer than before is a broken answer, not news.
	if (entries.length < 50) throw new Error("OpenRouter's list of models came back almost empty.");
	hub.db.set("catalog", { at: hub.now().toISOString(), entries } satisfies Catalog);
	return true;
}

/** "models/Claude_Opus-5.6" and "claude-opus-5-6" are the same model. */
const plain = (name: string) =>
	name
		.toLowerCase()
		.replace(/^.*\//, "")
		.replace(/[._\s]/g, "-");
/** Without the date or number of one release: "-20251001", "-2025-08-07", "-001". */
const undated = (name: string) => name.replace(/-(20\d{6}|20\d\d-\d\d-\d\d|00\d)$/, "");

/** Finds a provider's model in the catalog by the name the provider uses. */
export function matcher(entries: Entry[], provider: string): (name: string) => Entry | undefined {
	if (provider === "openrouter") {
		const byId = new Map(entries.map((entry) => [entry.id, entry]));
		return (name) => byId.get(name);
	}
	const maker = knownProviders.some((known) => known.id === provider) ? `${provider}/` : "";
	const byName = new Map(
		entries
			.filter((entry) => entry.id.startsWith(maker) && !entry.id.includes(":"))
			.map((entry) => [plain(entry.id), entry]),
	);
	return (name) => byName.get(plain(name)) ?? byName.get(undated(plain(name)));
}

/** "35b" in a name is 35 billion parameters; "8x7b" is 56. */
export function billions(name: string): number | null {
	const found = [...name.toLowerCase().matchAll(/(?<![a-z0-9.])(?:(\d+)x)?(\d+(?:\.\d+)?)b(?![a-z0-9])/g)];
	return found.length ? Math.max(...found.map(([, times, size]) => Number(times ?? 1) * Number(size))) : null;
}

/**
 * The router's first guess at how capable a model is, until it has seen it work.
 *
 * | tier | price, 3 parts input to 1 part output | or, without a price, parameters |
 * | ---- | ------------------------------------- | ------------------------------- |
 * | 3    | from $5 per million                   | from 100 billion                |
 * | 2    | from $0.50                            | from 14 billion                 |
 * | 1    | less                                  | fewer, or unknown on this machine |
 *
 * A cloud model with neither is 2. Free ones go by size, because nothing is what they cost, not what they are worth.
 */
export function tierOf(name: string, price: Pick<Model["price"], "input" | "output"> | null, local: boolean) {
	if (!local && price?.input != null && price.output != null && price.input + price.output > 0) {
		const mixed = (price.input * 3 + price.output) / 4;
		return mixed >= 5 ? 3 : mixed >= 0.5 ? 2 : 1;
	}
	const size = billions(name);
	if (size === null) return local ? 1 : 2;
	return size >= 100 ? 3 : size >= 14 ? 2 : 1;
}

const notChat =
	/embed|whisper|tts|dall-e|moderation|transcri|realtime|audio|image|sora|imagen|veo-|lyria|banana|aqa|rerank|robotics|babbage|davinci|instruct-0914|bge-|colbert/i;
const manyAtOnce = 30;

/** Keeps what a provider just listed, filled in from the catalog. Returns whether anything a person sees changed. */
export function keepListed(hub: Hub, provider: { id: string; local: boolean }, listed: Listed[]): boolean {
	const { entries } = catalog(hub);
	const match = matcher(entries, provider.id);
	const maker = knownProviders.some((known) => known.id === provider.id);
	const found = listed.flatMap((one) => {
		const entry = provider.local ? undefined : match(one.name);
		if (!entry && (provider.id === "openrouter" || notChat.test(one.name))) return [];
		return [{ one, entry }];
	});
	const on = startOn(found, maker);
	const all = () => hub.db.all("SELECT * FROM models WHERE provider = ? ORDER BY id", provider.id);
	const bare = (rows: ReturnType<typeof all>) => JSON.stringify(rows.map((row) => ({ ...row, seen_at: "" })));
	return hub.db.tx(() => {
		const before = bare(all());
		const now = hub.now().toISOString();
		for (const { one, entry } of found) {
			const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
			const unknown = { input: null, output: null, cacheRead: null, cacheWrite: null };
			saveModel(hub, {
				id: `${provider.id}/${one.name}`,
				provider: provider.id,
				name: one.name,
				label: entry && maker ? entry.label : (one.label ?? one.name),
				context: one.context ?? entry?.context ?? 8192,
				maxOutput: one.maxOutput ?? entry?.maxOutput ?? null,
				images: one.images ?? entry?.images ?? false,
				tools: one.tools ?? entry?.tools ?? false,
				thinking: one.thinking ?? entry?.thinking ?? false,
				// Someone else serving the same model sets their own price, so theirs is unknown.
				price: provider.local ? free : (maker && entry?.price) || unknown,
				longPrice: maker ? entry?.longPrice : undefined,
				tier: tierOf(one.name, entry?.price ?? null, provider.local),
				enabled: on.has(one.name),
				edited: false,
			});
		}
		// A server on this machine knows what it has. In the cloud, a list can miss one for a day.
		const names = new Set(found.map(({ one }) => `${provider.id}/${one.name}`));
		const limit = new Date(Date.parse(now) - (provider.local ? 0 : 7 * day)).toISOString();
		for (const row of all()) {
			if (!names.has(row.id as string) && (row.seen_at as string) <= limit)
				hub.db.run("UPDATE models SET hidden = 1 WHERE id = ?", row.id as string);
		}
		return before !== bare(all());
	});
}

/** Which models start turned on: everything from a short list, else what is current, else the three newest. */
function startOn(found: { one: Listed; entry?: Entry }[], maker: boolean): Set<string> {
	if (!maker && found.length <= manyAtOnce) return new Set(found.map(({ one }) => one.name));
	// The same model can be listed with and without a date. The shortest name is the one that stays right.
	const best = new Map<Entry, string>();
	for (const { one, entry } of found) {
		if (entry && one.name.length < (best.get(entry)?.length ?? Number.POSITIVE_INFINITY))
			best.set(entry, one.name);
	}
	const current = [...best].filter(([entry]) => entry.current);
	const chosen = current.length
		? current
		: [...best].sort(([a], [b]) => b.since.localeCompare(a.since)).slice(0, 3);
	return new Set(
		chosen.length ? chosen.map(([, name]) => name) : found.slice(0, 3).map(({ one }) => one.name),
	);
}
