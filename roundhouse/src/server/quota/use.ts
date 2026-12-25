// Sums of what was used, from the ledger, its hourly sums, and what is held for running requests.
import type { Scope, Span, Unit } from "../../shared/quota.ts";
import type { Hub } from "../hub.ts";
import { spanMs } from "./windows.ts";

const HOUR = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();

/**
 * Which rows count. Ledger, usage_hours and quota_holds name these columns alike.
 * A limit on a provider, model or app is about what went through the hub: a plan's use, read from logs, has its own.
 */
function rows(scope: Scope): { where: string; values: string[] } {
	switch (scope.type) {
		case "all":
			return { where: "1", values: [] };
		case "source":
			return { where: "source = ?", values: [scope.id] };
		case "project":
			return { where: "project = ?", values: [scope.id] };
		case "app":
			return { where: "source = 'hub' AND who_type = 'app' AND who_id = ?", values: [scope.id] };
		case "provider":
			return { where: "source = 'hub' AND provider = ?", values: [scope.id] };
		case "model":
			return { where: "source = 'hub' AND model = ?", values: [scope.id] };
	}
}

/**
 * What is added up. Tokens read from a cache aren't counted: they cost a tenth, and would drown the rest.
 * Dollars are dollars really paid, except for a plan, where they are what it would have cost.
 */
function sums(scope: Scope, unit: Unit) {
	if (unit === "requests") return { ledger: "(status <> 'error')", hours: "requests", holds: "1" };
	if (unit === "tokens")
		return {
			ledger: "input + output + cache_write",
			hours: "input + output + cache_write",
			holds: "input + output",
		};
	return scope.type === "source"
		? { ledger: "cost", hours: "cost", holds: "cost" }
		: { ledger: "cost * paid", hours: "paid_cost", holds: "cost * paid" };
}

export type Counted = { scope: Scope; unit: Unit; span: Span };

export function usedSince(hub: Hub, { scope, unit }: Counted, start: number): number {
	const { where, values } = rows(scope);
	const sum = sums(scope, unit);
	// The hour the window starts in is only partly inside it, so that one is read row by row.
	const whole = iso(Math.ceil(start / HOUR) * HOUR);
	return Math.max(
		0,
		hub.db.get<{ n: number }>(
			`SELECT (SELECT total(${sum.ledger}) FROM ledger WHERE at >= ? AND at < ? AND ${where})
				+ (SELECT total(${sum.hours}) FROM usage_hours WHERE hour >= ? AND ${where}) AS n`,
			iso(start),
			whole,
			...values,
			whole.slice(0, 13),
			...values,
		)!.n,
	);
}

/** Requests since then whose cost isn't known, so a sum of dollars is too low. To the hour. */
export function unpricedSince(hub: Hub, scope: Scope, start: number): number {
	const { where, values } = rows(scope);
	return hub.db.get<{ n: number }>(
		`SELECT total(unpriced) AS n FROM usage_hours WHERE hour >= ? AND ${where}`,
		iso(start).slice(0, 13),
		...values,
	)!.n;
}

/** Held for requests that are running. */
export function heldFor(hub: Hub, { scope, unit }: Counted, since = 0): number {
	const { where, values } = rows(scope);
	return hub.db.get<{ n: number }>(
		`SELECT total(${sums(scope, unit).holds}) AS n FROM quota_holds WHERE at > ? AND ${where}`,
		iso(since),
		...values,
	)!.n;
}

/** Use by requests that started after a moment. A provider's "left" already has the ones before it taken off. */
export function usedByRequestsAfter(hub: Hub, { scope, unit }: Counted, moment: number): number {
	const { where, values } = rows(scope);
	return hub.db.get<{ n: number }>(
		`SELECT total(${sums(scope, unit).ledger}) AS n FROM ledger
		WHERE at >= ? AND unixepoch(at, 'subsec') * 1000 - coalesce(total_ms, 0) > ? AND ${where}`,
		iso(moment),
		moment,
		...values,
	)!.n;
}

/** One span of use up to now, for the forecast: by request for 5 hours, by hour for longer. */
export function recentUse(hub: Hub, { scope, unit, span }: Counted, now: number, spans = 1) {
	const { where, values } = rows(scope);
	const sum = sums(scope, unit);
	const since = iso(now - spanMs[span] * spans);
	if (span === "5h" && spans === 1) {
		const uses = hub.db.all<{ at: string; amount: number }>(
			`SELECT at, ${sum.ledger} AS amount FROM ledger WHERE at >= ? AND ${where} AND status <> 'error' ORDER BY at`,
			since,
			...values,
		);
		return {
			uses: uses.map((use) => ({ at: Date.parse(use.at), amount: use.amount })),
			requests: uses.length,
		};
	}
	const hours = hub.db.all<{ hour: string; amount: number; requests: number }>(
		`SELECT hour, total(${sum.hours}) AS amount, sum(requests) AS requests FROM usage_hours
		WHERE hour >= ? AND ${where} GROUP BY hour ORDER BY hour`,
		since.slice(0, 13),
		...values,
	);
	return {
		uses: hours.map((use) => {
			const start = Date.parse(`${use.hour}:00:00.000Z`);
			return { at: (start + Math.min(start + HOUR, Math.max(start, now))) / 2, amount: use.amount };
		}),
		requests: hours.reduce((n, use) => n + use.requests, 0),
	};
}

/** For a rolling window: when enough of the use in it has left to make room for `need`. Null: not from this alone. */
export function roomAgainAt(
	hub: Hub,
	{ scope, unit, span }: Counted,
	now: number,
	need: number,
): number | null {
	const { where, values } = rows(scope);
	const found = hub.db.get<{ at: string }>(
		`SELECT at FROM (
			SELECT id, at, sum(${sums(scope, unit).ledger}) OVER (ORDER BY at, id) AS gone
			FROM ledger WHERE at >= ? AND ${where}
		) WHERE gone >= ? ORDER BY at, id LIMIT 1`,
		iso(now - spanMs[span]),
		...values,
		need,
	);
	return found ? Date.parse(found.at) + spanMs[span] + 1 : null;
}

/** The most that was used in one span so far. */
export function mostUsed(hub: Hub, counted: Counted, now: number): number | null {
	const back = Math.ceil((90 * 24 * HOUR) / spanMs[counted.span]);
	const { uses } = recentUse(hub, counted, now, Math.max(2, back));
	let most = 0;
	let inside = 0;
	let first = 0;
	for (const use of uses) {
		inside += use.amount;
		while (uses[first]!.at <= use.at - spanMs[counted.span]) inside -= uses[first++]!.amount;
		most = Math.max(most, inside);
	}
	return most || null;
}
