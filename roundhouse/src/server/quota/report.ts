// Use over time and the list of requests, for the Usage page. Sums come from usage_hours, so they stay fast.
import { type Decision, type Kind, kindNames, type Mode } from "../../shared/llm.ts";
import type { QuotaState } from "../../shared/quota.ts";
import type {
	By,
	Filter,
	Measure,
	Now,
	Range,
	Request,
	RequestDetail,
	Requests,
	Spent,
	Totals,
	UsageOverTime,
} from "../../shared/usage.ts";
import type { Hub } from "../hub.ts";
import { hubMode } from "./mode.ts";
import { quotas, timeZone } from "./quotas.ts";
import { sayWhen, windowAt } from "./windows.ts";

const HOUR = 3_600_000;
const sources = { "claude-code": "Claude Code", codex: "Codex" };
const columns: Record<Range, [unit: "hour" | "day" | "month", count: number]> = {
	day: ["hour", 24],
	week: ["day", 7],
	month: ["day", 30],
	year: ["month", 12],
};

/** Column edges up to now, oldest first: whole hours, or days and months on the person's calendar. */
function edgesOf(hub: Hub, range: Range): number[] {
	const [unit, count] = columns[range];
	const now = hub.now().getTime();
	if (unit === "hour") {
		const end = Math.floor(now / HOUR) * HOUR + HOUR;
		return Array.from({ length: count + 1 }, (_, i) => end - (count - i) * HOUR);
	}
	const zone = timeZone(hub);
	const window = windowAt(unit, null, now, zone);
	const edges = [window.start, window.end!];
	while (edges.length <= count) edges.unshift(windowAt(unit, null, edges[0]! - 1, zone).start);
	return edges;
}
const iso = (at: number) => new Date(at).toISOString();
/**
 * What was used between two moments, in rows like those of usage_hours. Where midnight isn't on a whole hour, as in
 * India, the pieces of an hour at both ends come from the ledger, so a day here is the same day a limit counts.
 */
const between = `(
	SELECT source, provider, model, who_type, who_id, project, requests, failed, input, output, cache_read,
		cache_write, cost, paid_cost, unpriced FROM usage_hours WHERE hour >= ? AND hour < ?
	UNION ALL
	SELECT source, provider, model, who_type, iif(who_type = 'app', who_id, ''), coalesce(project, ''),
		status <> 'error', status = 'error', input, output, cache_read, cache_write, cost, cost * paid, unpriced
	FROM ledger WHERE (at >= ? AND at < ?) OR (at >= ? AND at < ?))`;
function ends(from: number, to: number): string[] {
	const [first, last] = [Math.ceil(from / HOUR) * HOUR, Math.floor(to / HOUR) * HOUR];
	return [iso(first).slice(0, 13), iso(last).slice(0, 13), iso(from), iso(first), iso(last), iso(to)];
}
/** The kind of work isn't in usage_hours, so for that the ledger itself is read. */
const requestsBetween = `(
	SELECT coalesce(kind, '') AS kind, status <> 'error' AS requests, input, output, cache_read, cache_write, cost,
		cost * paid AS paid_cost, unpriced
	FROM ledger WHERE at >= ? AND at < ?)`;
const rowsOf = (by: By, from: number, to: number): [source: string, values: string[]] =>
	by === "kind" ? [requestsBetween, [iso(from), iso(to)]] : [between, ends(from, to)];

const measures: Record<Measure, string> = {
	paid: "paid_cost",
	covered: "cost - paid_cost",
	tokens: "input + output + cache_read + cache_write",
	requests: "requests",
};
/** What a group is told apart by, and which rows have none. */
const keys: Record<By, string> = {
	model: "model",
	provider: "iif(source = 'hub', provider, source)",
	project: "project",
	kind: "kind",
	who: "iif(source <> 'hub', source, iif(who_type = 'app', 'app:' || who_id, who_type))",
};
const whoNames: Record<string, string> = {
	chat: "Chat",
	task: "Tasks on the board",
	system: "The hub itself",
	app: "Other apps",
	...sources,
};

function nameOf(hub: Hub, by: By, key: string): string {
	const find = (sql: string, id = key) => hub.db.get<{ name: string }>(sql, id)?.name;
	if (by === "model") return find("SELECT label AS name FROM models WHERE id = ?") ?? key;
	if (by === "provider") return whoNames[key] ?? find("SELECT name FROM providers WHERE id = ?") ?? key;
	if (by === "project") return key ? (find("SELECT name FROM projects WHERE id = ?") ?? key) : "No project";
	if (by === "kind") return key ? (kindNames[key as Kind] ?? key) : "Not known";
	return key.startsWith("app:")
		? (find("SELECT name FROM apps WHERE id = ?", key.slice(4)) ?? "A removed app")
		: (whoNames[key] ?? key);
}

/** Groups past this many are drawn as one: more colors than this can't be told apart. */
const most = 4;

export function overTime(hub: Hub, range: Range, by: By, measure: Measure): UsageOverTime {
	const edges = edgesOf(hub, range);
	const starts = edges.slice(0, -1);
	const sums = new Map<string, number[]>();
	for (const [column, start] of starts.entries()) {
		const [rows, times] = rowsOf(by, start, edges[column + 1]!);
		for (const { key, n } of hub.db.all<{ key: string; n: number }>(
			`SELECT ${keys[by]} AS key, total(${measures[measure]}) AS n FROM ${rows}
			GROUP BY key HAVING n > 0`,
			...times,
		)) {
			let values = sums.get(key);
			if (!values) {
				values = starts.map(() => 0);
				sums.set(key, values);
			}
			values[column]! += n;
		}
	}
	const add = (values: number[]) => values.reduce((sum, n) => sum + n, 0);
	const all = [...sums]
		.map(([key, values]) => ({ key: key as string | null, values, total: add(values) }))
		.sort((a, b) => b.total - a.total);
	const rest = all.length > most + 1 ? all.splice(most) : [];
	if (rest.length) {
		const values = starts.map((_, i) => add(rest.map((group) => group.values[i]!)));
		all.push({ key: null, values, total: add(values) });
	}
	return {
		edges: edges.map((at) => new Date(at).toISOString()),
		groups: all.map((group) => ({
			...group,
			name: group.key === null ? "Everything else" : nameOf(hub, by, group.key),
		})),
		total: add(all.map((group) => group.total)),
	};
}

const sumOf = (hub: Hub, from: number, to: number) =>
	hub.db.get<Totals>(
		`SELECT total(paid_cost) AS paid, total(cost - paid_cost) AS covered, total(input + cache_write) AS input,
			total(output) AS output, total(cache_read) AS cached, total(requests) AS requests, total(failed) AS failed,
			total(unpriced) AS unpriced
		FROM ${between}`,
		...ends(from, to),
	)!;

export function totals(hub: Hub, range: Range): Totals {
	const edges = edgesOf(hub, range);
	return sumOf(hub, edges[0]!, edges.at(-1)!);
}

/**
 * The time right before the one on the chart. The last column isn't over yet, so this is as long as what has passed,
 * not as the whole chart: else every morning would look like a drop.
 */
export function before(hub: Hub, range: Range): Totals | null {
	const start = edgesOf(hub, range)[0]!;
	const from = 2 * start - hub.now().getTime();
	const first = hub.db.get<{ hour: string | null }>("SELECT min(hour) AS hour FROM usage_hours")?.hour;
	return first && first <= iso(from).slice(0, 13) ? sumOf(hub, from, start) : null;
}

/** Each group with everything it used, the most of what is measured first. */
export function spent(hub: Hub, range: Range, by: By, measure: Measure): Spent[] {
	const edges = edgesOf(hub, range);
	const [rows, times] = rowsOf(by, edges[0]!, edges.at(-1)!);
	return hub.db
		.all<Omit<Spent, "name">>(
			`SELECT ${keys[by]} AS key, total(paid_cost) AS paid, total(cost - paid_cost) AS covered,
				total(${measures.tokens}) AS tokens, total(requests) AS requests, total(unpriced) AS unpriced
			FROM ${rows} GROUP BY 1 HAVING total(requests) > 0`,
			...times,
		)
		.toSorted((a, b) => b[measure] - a[measure] || b.requests - a.requests)
		.map((group) => ({ ...group, name: nameOf(hub, by, group.key) }));
}

type LedgerRow = {
	id: number;
	at: string;
	source: Request["source"];
	model: string;
	provider: string;
	label: string | null;
	who_type: string;
	who_id: string;
	who_name: string | null;
	project_name: string | null;
	kind: string | null;
	input: number;
	output: number;
	cache_read: number;
	cache_write: number;
	cost: number;
	unpriced: number;
	paid: number;
	first_ms: number | null;
	total_ms: number | null;
	status: Request["status"];
	error: string | null;
};
const select = `SELECT l.id, l.at, l.source, l.model, l.provider, m.label, l.unpriced,
	l.who_type, l.who_id, l.kind, l.input, l.output, l.cache_read, l.cache_write, l.cost, l.paid,
	l.first_ms, l.total_ms, l.status, l.error, j.name AS project_name,
	CASE l.who_type WHEN 'app' THEN (SELECT name FROM apps WHERE id = l.who_id)
		WHEN 'chat' THEN (SELECT title FROM conversations WHERE id = l.who_id) END AS who_name
	FROM ledger l LEFT JOIN models m ON m.id = l.model
	LEFT JOIN projects j ON j.id = l.project`;

function whoOf(row: LedgerRow): string {
	if (row.source !== "hub") return sources[row.source] + (row.project_name ? `, ${row.project_name}` : "");
	if (row.who_type === "chat") return row.who_name ? `Chat: ${row.who_name}` : "Chat";
	if (row.who_type === "app") return row.who_name ?? "A removed app";
	if (row.who_type === "task") return row.project_name ? `Task, ${row.project_name}` : "Task";
	return "The hub itself";
}
const toRequest = (row: LedgerRow): Request => ({
	id: row.id,
	at: row.at,
	source: row.source,
	model: row.model,
	modelName: row.label,
	who: whoOf(row),
	kind: row.kind,
	input: row.input + row.cache_write,
	output: row.output,
	cached: row.cache_read,
	cost: row.cost,
	paid: !!row.paid,
	unpriced: !!row.unpriced,
	firstMs: row.first_ms,
	totalMs: row.total_ms,
	status: row.status,
	error: row.error,
});

/** Newest first. `before` is the `next` of the page before. */
export function requests(hub: Hub, filter: Filter, before: string | null, limit: number): Requests {
	const where: string[] = [];
	const values: (string | number)[] = [];
	for (const name of ["source", "model", "provider", "project", "status"] as const) {
		const value = filter[name];
		if (value === undefined) continue;
		where.push(`l.${name} = ?`);
		values.push(value);
	}
	const [, at, id] = /^(\d{4}-[\dT:.Z-]+)_(\d+)$/.exec(before ?? "") ?? [];
	if (at && id) {
		where.push("(l.at, l.id) < (?, ?)");
		values.push(at, Number(id));
	}
	const rows = hub.db.all<LedgerRow>(
		`${select} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.at DESC, l.id DESC LIMIT ?`,
		...values,
		limit + 1,
	);
	const more = rows.length > limit;
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return { rows: page.map(toRequest), next: more && last ? `${last.at}_${last.id}` : null };
}

export function requestDetail(hub: Hub, id: number): RequestDetail | undefined {
	const row = hub.db.get<LedgerRow>(`${select} WHERE l.id = ?`, id);
	if (!row) return;
	const kept = hub.db.get<{ decision: string | null }>(
		"SELECT decision FROM ledger WHERE id = ?",
		id,
	)?.decision;
	const decision = kept ? (JSON.parse(kept) as Decision) : null;
	const names: Record<string, string> = {};
	for (const { model } of decision?.considered ?? []) names[model] = nameOf(hub, "model", model);
	return { ...toRequest(row), decision, names };
}

/**
 * A spreadsheet runs a cell that starts with one of these as a formula, and names of models and conversations come
 * from outside. The apostrophe makes it text.
 */
const cell = (value: string | number | null) => {
	if (typeof value === "number") return String(value);
	const text = /^[=+\-@\t\r\n]/.test(value ?? "") ? `'${value}` : (value ?? "");
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const heads = [
	"Time (UTC)",
	"From",
	"Model",
	"Asked by",
	"Kind",
	"Tokens in",
	"Tokens out",
	"Tokens from cache",
	"Dollars",
	"Paid",
	"First token (ms)",
	"Total (ms)",
	"Status",
	"Error",
];

/** Every request the filter leaves, a page at a time, so that a big ledger neither fills memory nor blocks the hub. */
export function* csv(hub: Hub, filter: Filter): Generator<string> {
	yield `${heads.join()}\r\n`;
	let before: string | null = null;
	do {
		const page: Requests = requests(hub, filter, before, 2000);
		before = page.next;
		yield page.rows
			.map((row) =>
				[
					row.at,
					row.source === "hub" ? "Roundhouse" : sources[row.source],
					row.model,
					row.who,
					row.kind,
					row.input,
					row.output,
					row.cached,
					// An empty cell is "not known"; a 0 would be added up as free.
					row.unpriced ? null : row.cost,
					row.paid ? "yes" : "no",
					row.firstMs,
					row.totalMs,
					row.status,
					row.error,
				]
					.map(cell)
					.join(),
			)
			.map((line) => `${line}\r\n`)
			.join("");
	} while (before);
}

const doing: Record<Exclude<Mode, "auto">, string> = {
	best: "The best model first, whatever it costs.",
	thrifty: "The cheapest model that will do.",
	local: "Nothing leaves this machine.",
	off: "Only the model you choose.",
};
const share = (quota: QuotaState) => (quota.used + quota.held) / quota.amount;

export function rightNow(hub: Hub): Now {
	const mode = hubMode(hub);
	const live = quotas(hub).filter((quota) => quota.enabled);
	// A provider's limit for this minute is over before anyone has read it. It counts for the router, not here.
	const lasting = live.filter((quota) => quota.span !== "minute");
	const tightest = lasting.toSorted((a, b) => b.pressure - a.pressure || share(b) - share(a))[0] ?? null;
	return { mode, line: mode === "auto" ? autoLine(hub, tightest, lasting) : doing[mode], tightest };
}

function autoLine(hub: Hub, tightest: QuotaState | null, all: QuotaState[]): string {
	if (!tightest) return "Picks the best model for each request.";
	const say = (at: string) => sayWhen(Date.parse(at), hub.now().getTime(), timeZone(hub));
	const { label, forecast, pressure, window } = tightest;
	if (share(tightest) >= 1)
		return `“${label}” is used up${window.end ? ` until it resets ${say(window.end)}` : ""}.`;
	if (pressure > 0.05)
		return forecast.known && forecast.runsOutAt
			? `Saving: “${label}” runs out ${say(forecast.runsOutAt)}.`
			: `Saving: “${label}” is nearly used up.`;
	const spare = all.find((quota) => quota.spare);
	if (spare?.window.end)
		return `Using better models: a lot of “${spare.label}” is left, and it resets ${say(spare.window.end)}.`;
	return "On pace. The best model for each request.";
}
