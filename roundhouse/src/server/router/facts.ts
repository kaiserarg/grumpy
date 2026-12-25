import type { Kind, Mode, RunRequest } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { models, providers } from "../providers/models.ts";
import { quotaFor } from "../quota/quotas.ts";
import type { Facts } from "./choose.ts";
import { pickOf } from "./corrections.ts";
import { estimate } from "./kind.ts";
import { fade } from "./learn.ts";
import { restUntil } from "./rest.ts";

/** Tokens an answer of each kind usually takes. Our guesses; only the order of the costs depends on them. */
const usual: Record<Kind, number> = {
	quick: 300,
	extract: 400,
	writing: 900,
	long: 900,
	agent: 800,
	code: 1_500,
	hard: 3_000,
};

type Speed = Facts["models"][number]["speed"];
const speeds = new WeakMap<Hub, Map<string, { at: number; speed: Speed }>>();
const median = (values: number[]) =>
	values.length ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)]! : null;

/** The middle of the last 20 answers. Kept for ten minutes, because it hardly moves and is read for every request. */
function speedOf(hub: Hub, model: string): Speed {
	let known = speeds.get(hub);
	if (!known) {
		known = new Map();
		speeds.set(hub, known);
	}
	const now = hub.now().getTime();
	const have = known.get(model);
	if (have && now - have.at < 600_000) return have.speed;
	const rows = hub.db.all<{ first_ms: number; total_ms: number; output: number }>(
		`SELECT first_ms, total_ms, output FROM ledger
		WHERE model = ? AND status = 'ok' AND first_ms IS NOT NULL ORDER BY at DESC LIMIT 20`,
		model,
	);
	const speed = {
		firstMs: median(rows.map((row) => row.first_ms)),
		// A few tokens say nothing about the rate.
		perSecond: median(
			rows
				.filter((row) => row.output >= 20 && row.total_ms > row.first_ms)
				.map((row) => (row.output * 1000) / (row.total_ms - row.first_ms)),
		),
	};
	// Someone's first answers should count at once.
	if (rows.length >= 5) known.set(model, { at: now, speed });
	return speed;
}

/** Providers keep a cache for minutes; a local engine keeps the last conversation until another takes its place. */
const cacheLasts = { cloud: 5 * 60_000, local: 60 * 60_000 };

function lastIn(hub: Hub, thread: string | undefined, all: Map<string, Model>): Facts["last"] {
	if (!thread) return null;
	const row = hub.db.get<{
		model: string;
		at: string;
		input: number;
		cache_read: number;
		cache_write: number;
		protocol: string | null;
	}>(
		`SELECT l.model, l.at, l.input, l.cache_read, l.cache_write, p.protocol
		FROM ledger l LEFT JOIN providers p ON p.id = l.provider
		WHERE l.thread = ? AND l.status = 'ok' ORDER BY l.id DESC LIMIT 1`,
		thread,
	);
	if (!row) return null;
	const age = hub.now().getTime() - Date.parse(row.at);
	const fresh = age < (all.get(row.model)?.local ? cacheLasts.local : cacheLasts.cloud);
	// Anthropic caches what it is told to and reports it. The others cache the whole prompt by themselves.
	const kept = row.cache_read + row.cache_write + (row.protocol === "anthropic" ? 0 : row.input);
	return { model: row.model, cached: fresh ? kept : 0 };
}

/** Reads what the router needs to know from the database. */
export function gather(hub: Hub, request: RunRequest, kind: Kind, mode: Mode): Facts {
	const byId = new Map(providers(hub).map((provider) => [provider.id, provider]));
	const wanted = request.model === "auto" ? null : request.model;
	// Catalogs list hundreds of models nobody turned on. They aren't candidates, unless asked for by name.
	const candidates = models(hub).filter(
		(model) => model.id === wanted || (model.enabled && byId.get(model.provider)?.enabled),
	);
	const now = hub.now();
	const stats = new Map(
		hub.db
			.all<{ model: string; good: number; bad: number; updated_at: string }>(
				"SELECT model, good, bad, updated_at FROM route_stats WHERE kind = ?",
				kind,
			)
			.map((row) => [row.model, row]),
	);
	const quotas = quotaFor(hub, request, candidates);
	return {
		kind,
		mode,
		wanted,
		fallback: !!request.fallback,
		avoid: request.avoid ?? [],
		pick: pickOf(hub, kind),
		floor: request.floor ?? 0,
		needs: {
			context: estimate(request),
			output: Math.min(request.maxOutput ?? Number.POSITIVE_INFINITY, usual[kind]),
			images: request.messages.some((message) => message.content.some((part) => part.type === "image")),
			tools: !!request.tools?.length,
			private: !!request.private,
		},
		last: lastIn(hub, request.thread, new Map(candidates.map((model) => [model.id, model]))),
		models: candidates.map((model) => {
			const seen = stats.get(model.id);
			const left = seen ? fade(seen.updated_at, now) : 0;
			return {
				...model,
				provider_: byId.get(model.provider)!,
				stats: { good: (seen?.good ?? 0) * left, bad: (seen?.bad ?? 0) * left },
				speed: speedOf(hub, model.id),
				quota: quotas.get(model.id) ?? { pressure: 0, spare: false, out: null },
				restUntil: restUntil(hub, model),
			};
		}),
		now: now.toISOString(),
		random: hub.random,
	};
}
