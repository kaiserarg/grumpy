// The limits a person set and those a provider reported: where each stands, and what they mean for a request.

import type { z } from "zod";
import type { RunRequest } from "../../shared/llm.ts";
import type { LogChoice } from "../../shared/logs.ts";
import type { Model } from "../../shared/model.ts";
import { costOf, ratesFor } from "../../shared/price.ts";
import {
	amountOf,
	type Forecast,
	type NewQuota,
	type QuotaChange,
	type QuotaState,
	type Scope,
	type Span,
	type Suggestion,
	spanNames,
	type Unit,
} from "../../shared/quota.ts";
import type { Hub } from "../hub.ts";
import type { Limit } from "../providers/adapter.ts";
import { token } from "../secrets.ts";
import { estimate } from "./estimate.ts";
import { forecast, pressureOf, spareOf } from "./forecast.ts";
import {
	heldFor,
	mostUsed,
	recentUse,
	roomAgainAt,
	unpricedSince,
	usedByRequestsAfter,
	usedSince,
} from "./use.ts";
import { sayWhen, spanMs, type Window, windowAt } from "./windows.ts";

type QuotaRow = {
	id: string;
	label: string;
	scope_type: Scope["type"];
	scope_id: string | null;
	unit: Unit;
	amount: number;
	span: Span;
	anchor: string | null;
	hard: number;
	reported: number;
	reported_left: number | null;
	reported_reset: string | null;
	reported_at: string | null;
	enabled: number;
	warned: string | null;
};
type Standing = { row: QuotaRow; scope: Scope; window: Window; used: number; held: number };

/** The person's own, unless they set another. */
export const timeZone = (hub: Hub) =>
	hub.db.setting<string | null>("time_zone", null) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

const scopeOf = (row: QuotaRow) =>
	(row.scope_type === "all" ? { type: "all" } : { type: row.scope_type, id: row.scope_id }) as Scope;
const all = (hub: Hub) => hub.db.all<QuotaRow>("SELECT * FROM quotas ORDER BY reported, rowid");
const byId = (hub: Hub, id: string) => hub.db.get<QuotaRow>("SELECT * FROM quotas WHERE id = ?", id);

const sources = { "claude-code": "Claude Code", codex: "Codex" };
const names = {
	provider: "SELECT name FROM providers WHERE id = ?",
	model: "SELECT label AS name FROM models WHERE id = ?",
	project: "SELECT name FROM projects WHERE id = ?",
	app: "SELECT name FROM apps WHERE id = ?",
};
/** The scope in words, or undefined when what it applies to is gone. */
function nameOf(hub: Hub, scope: Scope): string | undefined {
	if (scope.type === "all") return "everything";
	if (scope.type === "source") return sources[scope.id];
	return hub.db.get<{ name: string }>(names[scope.type], scope.id)?.name;
}

function standing(hub: Hub, row: QuotaRow, now: number): Standing {
	const scope = scopeOf(row);
	const counted = { scope, unit: row.unit, span: row.span };
	const reset = row.reported_reset ? Date.parse(row.reported_reset) : null;
	if (row.reported && reset !== null && now < reset) {
		// Theirs is the count that matters. Take off only what was sent since they said it.
		const said = Date.parse(row.reported_at!);
		return {
			row,
			scope,
			window: { start: reset - spanMs[row.span], end: reset },
			used: row.amount - row.reported_left! + usedByRequestsAfter(hub, counted, said),
			held: heldFor(hub, counted, said),
		};
	}
	const anchor = reset ?? (row.anchor ? Date.parse(row.anchor) : null);
	const window = windowAt(row.span, anchor, now, timeZone(hub));
	return { row, scope, window, used: usedSince(hub, counted, window.start), held: heldFor(hub, counted) };
}

/** The forecast, and what it means for choosing a model. */
function outlook(hub: Hub, { row, scope, window, used, held }: Standing, now: number) {
	const { amount, span, unit } = row;
	const total = used + held;
	const ahead: Forecast =
		span === "minute"
			? { known: false }
			: forecast({
					now,
					amount,
					used: total,
					end: window.end,
					span: spanMs[span],
					...recentUse(hub, { scope, unit, span }, now),
				});
	return {
		ahead,
		pressure: pressureOf(amount, total, window.end === null, ahead),
		// Dollars that aren't spent aren't lost, so a budget never says "use it up".
		spare:
			unit !== "dollars" &&
			span !== "minute" &&
			window.end !== null &&
			spareOf(amount, total, window.start, window.end, now, ahead),
	};
}

/** "at 14:05" of the reset, or for a rolling window of the moment `need` fits again. */
function roomAt(hub: Hub, { row, scope, window, used, held }: Standing, now: number, need: number) {
	if (window.end !== null) return window.end;
	const missing = Math.max(used + held + need - row.amount, Number.MIN_VALUE);
	return roomAgainAt(hub, { scope, unit: row.unit, span: row.span }, now, missing);
}

const each = (span: Span) => (span === "5h" ? "per 5 hours" : `a ${span}`);

function refusal(
	hub: Hub,
	one: Standing,
	now: number,
	need: number,
): { out: string; resetsAt: string | null } {
	const { row, scope, used, held } = one;
	const about = nameOf(hub, scope) ?? "something that was removed";
	const at = roomAt(hub, one, now, need);
	const limit = `${amountOf(row.unit, row.amount)} ${each(row.span)}`;
	const what = row.reported
		? `${about} has reached its provider's limit of ${limit}`
		: `${row.label ? `“${row.label}”` : `The limit on ${about}`} (${limit})`;
	const left = row.amount - used - held;
	const state = row.reported
		? "."
		: left <= 0
			? " is used up."
			: ` has ${amountOf(row.unit, left)} left, and this needs about ${amountOf(row.unit, need)}.`;
	const when =
		at === null
			? ""
			: one.window.end === null
				? ` There is room again ${sayWhen(at, now, timeZone(hub))}.`
				: ` It resets ${sayWhen(at, now, timeZone(hub))}.`;
	return { out: what + state + when, resetsAt: at === null ? null : new Date(at).toISOString() };
}

/** What a request of this size will cost at most: as if all of its prompt were new, and written to a cache. */
export function needOf(model: Model, { input, output }: { input: number; output: number }) {
	const rates = ratesFor(model, input);
	const written = (rates.cacheWrite ?? 0) > (rates.input ?? 0);
	return costOf(model, {
		input: written ? 0 : input,
		output,
		cacheRead: 0,
		cacheWrite: written ? input : 0,
	});
}

type Asking = Pick<RunRequest, "who" | "messages" | "tools" | "maxOutput">;
export type ModelQuota = {
	pressure: number;
	spare: boolean;
	/** Set when a hard limit has no room for this request: what ran out and when it resets, as a sentence. */
	out: string | null;
	resetsAt: string | null;
};

function applies(scope: Scope, model: Model, { type, id, project }: RunRequest["who"]) {
	switch (scope.type) {
		case "all":
			return true;
		case "provider":
			return model.provider === scope.id;
		case "model":
			return model.id === scope.id;
		case "app":
			return type === "app" && id === scope.id;
		case "project":
			return project === scope.id;
		case "source":
			return false; // that program calls its provider by itself
	}
}

/** What the limits say about each model for this request. A model that isn't in the map has no limit on it. */
export function quotaFor(
	hub: Hub,
	request: Asking,
	models: Model[],
	/** Leaves out the forecast, when only `out` matters. */
	outOnly = false,
): Map<string, ModelQuota> {
	const now = hub.now().getTime();
	const found = new Map<string, ModelQuota>();
	const size = estimate(request);
	for (const row of all(hub)) {
		if (!row.enabled) continue;
		const scope = scopeOf(row);
		const under = models.filter((model) => applies(scope, model, request.who));
		if (!under.length) continue;
		const one = standing(hub, row, now);
		const ahead = outOnly ? null : outlook(hub, one, now);
		const said = new Map<number, ReturnType<typeof refusal>>();
		for (const model of under) {
			const { input, output } = model.price;
			// What costs nothing still works when the money is gone.
			if (row.unit === "dollars" && (model.local || (input === 0 && output === 0))) continue;
			const so = found.get(model.id) ?? { pressure: 0, spare: false, out: null, resetsAt: null };
			found.set(model.id, so);
			if (ahead) {
				so.pressure = Math.max(so.pressure, ahead.pressure);
				so.spare ||= ahead.spare;
			}
			if (!row.hard) continue;
			const need =
				row.unit === "requests"
					? 1
					: row.unit === "tokens"
						? size.input + size.output
						: needOf(model, size).cost;
			const left = row.amount - one.used - one.held;
			let no: ReturnType<typeof refusal> | undefined;
			if (row.unit === "dollars" && (input === null || output === null))
				no = {
					out: `Its price isn't known, so it can't be held to the limit of ${amountOf(row.unit, row.amount)} ${each(row.span)}. Set a price on the Models page.`,
					resetsAt: null,
				};
			// A provider counts in its own way and refills as time goes, so only an empty one is a no.
			else if (row.reported ? left < Math.min(1, need) : left <= 0 || need > left) {
				no = said.get(need) ?? refusal(hub, one, now, row.reported ? 0 : need);
				said.set(need, no);
			}
			// With several in the way, the last one to clear is the one to wait for.
			if (no && (!so.out || (so.resetsAt && (!no.resetsAt || no.resetsAt > so.resetsAt))))
				Object.assign(so, no);
			if (no) so.pressure = 1;
		}
	}
	for (const so of found.values()) so.spare &&= so.pressure === 0;
	return found;
}

export type Room = {
	tokens: number /** Of the limit with the least room. */;
	full: ReturnType<typeof refusal>;
};
/** How many more tokens this model may write before a hard limit is used up, with every request that runs now. */
export function roomFor(hub: Hub, { who }: Pick<RunRequest, "who">, model: Model, prompt: number): Room {
	const now = hub.now().getTime();
	const room: Room = { tokens: Number.POSITIVE_INFINITY, full: { out: "", resetsAt: null } };
	const rate = model.local ? 0 : (ratesFor(model, prompt).output ?? 0) / 1e6;
	for (const row of all(hub)) {
		// A provider's own limit is counted and kept by the provider.
		if (!row.enabled || !row.hard || row.reported || row.unit === "requests") continue;
		if (!applies(scopeOf(row), model, who) || (row.unit === "dollars" && !rate)) continue;
		const one = standing(hub, row, now);
		const left = Math.max(0, row.amount - one.used - one.held);
		const tokens = Math.floor(row.unit === "dollars" ? left / rate : left);
		if (tokens < room.tokens)
			Object.assign(room, { tokens, full: refusal(hub, { ...one, held: row.amount - one.used }, now, 0) });
	}
	return room;
}

/** How the limits on a program's own plan stand, for deciding whether to start it. */
export function quotaOfSource(hub: Hub, source: "claude-code" | "codex"): ModelQuota {
	const now = hub.now().getTime();
	const so: ModelQuota = { pressure: 0, spare: false, out: null, resetsAt: null };
	for (const row of all(hub)) {
		if (!row.enabled || row.scope_type !== "source" || row.scope_id !== source) continue;
		const one = standing(hub, row, now);
		const { pressure, spare } = outlook(hub, one, now);
		so.pressure = Math.max(so.pressure, pressure);
		so.spare ||= spare;
		if (!row.hard || one.used < row.amount) continue;
		const no = refusal(hub, one, now, 0);
		if (!so.out || (so.resetsAt && (!no.resetsAt || no.resetsAt > so.resetsAt))) Object.assign(so, no);
	}
	so.spare &&= so.pressure === 0;
	return so;
}

/** One sentence on how it stands. */
function words(hub: Hub, one: Standing, ahead: Forecast, spare: boolean, now: number): string {
	const { row, window, used, held } = one;
	const say = (at: number) => sayWhen(at, now, timeZone(hub));
	if (!row.enabled) return "Turned off.";
	if (one.scope.type === "source" && !hub.db.setting<LogChoice>("logs", {})[one.scope.id])
		return `Nothing new is counted: ${sources[one.scope.id]}'s logs aren't read. Turn that on in Settings.`;
	const resets = window.end === null ? "" : `, and it resets ${say(window.end)}`;
	if (used + held >= row.amount) {
		const at = roomAt(hub, one, now, 0);
		if (at === null) return "Used up by requests that are running now.";
		return `Used up. ${window.end === null ? "There is room again" : "It resets"} ${say(at)}.`;
	}
	const left = amountOf(row.unit, row.amount - used - held);
	if (spare) return `${left} left${resets}, so there is room for the better models.`;
	if (row.span === "minute") return `${left} left${resets}.`;
	if (!ahead.known) return `${left} left${resets}. Not enough use yet to tell whether that will do.`;
	if (ahead.runsOutAt) {
		const out = say(Date.parse(ahead.runsOutAt));
		return `At this rate it runs out ${out}${window.end === null ? "" : `, and it only resets ${say(window.end)}`}.`;
	}
	const share = Math.round((ahead.expected / row.amount) * 100);
	return window.end === null
		? `On pace: at most about ${share}% is used in any ${spanNames[row.span]}.`
		: `On pace: about ${share}% will be used when it resets ${say(window.end)}.`;
}

function missing(hub: Hub, { row, scope, window }: Standing): string {
	const n = row.enabled && row.unit === "dollars" ? unpricedSince(hub, scope, window.start) : 0;
	if (!n) return "";
	return n === 1
		? " One request isn't in this, because its price wasn't known."
		: ` ${n} requests aren't in this, because their price wasn't known.`;
}

function state(hub: Hub, row: QuotaRow): QuotaState {
	const now = hub.now().getTime();
	const one = standing(hub, row, now);
	const { scope, window, used, held } = one;
	const { ahead, pressure, spare } = outlook(hub, one, now);
	const about = nameOf(hub, scope) ?? "Something that was removed";
	return {
		id: row.id,
		label: row.label || `${amountOf(row.unit, row.amount)} ${each(row.span)}`,
		named: row.label !== "",
		scope,
		about,
		unit: row.unit,
		amount: row.amount,
		span: row.span,
		hard: !!row.hard,
		enabled: !!row.enabled,
		reported: !!row.reported,
		resetsAt: row.anchor,
		used,
		held,
		left: Math.max(0, row.amount - used - held),
		window: {
			start: new Date(window.start).toISOString(),
			end: window.end === null ? null : new Date(window.end).toISOString(),
		},
		forecast: ahead,
		pressure,
		spare,
		words: words(hub, one, ahead, spare, now) + missing(hub, one),
	};
}

export const quotas = (hub: Hub): QuotaState[] => all(hub).map((row) => state(hub, row));

/** A reason why not, for the page. */
export class QuotaProblem extends Error {}

export function addQuota(hub: Hub, quota: z.output<typeof NewQuota>): QuotaState {
	if (nameOf(hub, quota.scope) === undefined)
		throw new QuotaProblem(`There is no such ${quota.scope.type}. It may have been removed.`);
	const id = token();
	hub.db.run(
		`INSERT INTO quotas (id, label, scope_type, scope_id, unit, amount, span, anchor, hard, enabled)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id,
		quota.label,
		quota.scope.type,
		quota.scope.type === "all" ? null : quota.scope.id,
		quota.unit,
		quota.amount,
		quota.span,
		quota.resetsAt && new Date(quota.resetsAt).toISOString(),
		+quota.hard,
		+quota.enabled,
	);
	hub.bus.tell("quotas", id);
	return state(hub, byId(hub, id)!);
}

export function changeQuota(
	hub: Hub,
	id: string,
	change: z.output<typeof QuotaChange>,
): QuotaState | undefined {
	const row = byId(hub, id);
	if (!row) return;
	if (row.reported && Object.keys(change).some((key) => key !== "enabled"))
		throw new QuotaProblem("The provider sets this limit. It can only be turned off here.");
	const scope = change.scope ?? scopeOf(row);
	if (change.scope && nameOf(hub, scope) === undefined)
		throw new QuotaProblem(`There is no such ${scope.type}. It may have been removed.`);
	hub.db.run(
		`UPDATE quotas SET label = ?, scope_type = ?, scope_id = ?, unit = ?, amount = ?, span = ?, anchor = ?,
			hard = ?, enabled = ?, warned = NULL WHERE id = ?`,
		change.label ?? row.label,
		scope.type,
		scope.type === "all" ? null : scope.id,
		change.unit ?? row.unit,
		change.amount ?? row.amount,
		change.span ?? row.span,
		change.resetsAt === undefined ? row.anchor : change.resetsAt && new Date(change.resetsAt).toISOString(),
		+(change.hard ?? !!row.hard),
		+(change.enabled ?? !!row.enabled),
		id,
	);
	hub.bus.tell("quotas", id);
	return state(hub, byId(hub, id)!);
}

export function removeQuota(hub: Hub, id: string): boolean {
	const row = byId(hub, id);
	if (!row) return false;
	if (row.reported)
		throw new QuotaProblem("The provider would report this limit again. Turn it off instead.");
	hub.db.run("DELETE FROM quotas WHERE id = ?", id);
	hub.bus.tell("quotas", id);
	return true;
}

/** Keeps the limits a provider reported in its response headers. */
export function reported(hub: Hub, _provider: string, model: string, limits: Limit[]) {
	const now = hub.now().toISOString();
	for (const { unit, span, amount, left, reset } of limits) {
		const at = Date.parse(reset);
		// Headers come from outside: what makes no sense is dropped.
		if (!(amount > 0) || !Number.isFinite(amount) || !Number.isFinite(left) || Number.isNaN(at)) continue;
		hub.db.run(
			`INSERT INTO quotas (id, label, scope_type, scope_id, unit, amount, span, hard, reported,
				reported_left, reported_reset, reported_at)
			VALUES (?, '', 'model', ?, ?, ?, ?, 1, 1, ?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET amount = excluded.amount, reported_left = excluded.reported_left,
				reported_reset = excluded.reported_reset, reported_at = excluded.reported_at`,
			`reported:${model}:${unit}:${span}`,
			model,
			unit,
			amount,
			span,
			Math.min(amount, Math.max(0, left)),
			new Date(at).toISOString(),
			now,
		);
	}
	if (limits.length) hub.bus.tell("quotas");
}

/** Says so, once per window, when a limit was reached. Call it after adding to the ledger. */
export function checkQuotas(hub: Hub) {
	const now = hub.now().getTime();
	for (const row of all(hub)) {
		if (!row.enabled || row.reported) continue;
		const one = standing(hub, row, now);
		const reached = one.used >= row.amount;
		const window = one.window.end === null ? "rolling" : new Date(one.window.start).toISOString();
		if (reached && row.warned !== window) {
			hub.db.run("UPDATE quotas SET warned = ? WHERE id = ?", window, row.id);
			hub.bus.tell("quotas", row.id, { warning: refusal(hub, one, now, 0).out, hard: !!row.hard });
		} else if (!reached && row.warned === "rolling")
			hub.db.run("UPDATE quotas SET warned = NULL WHERE id = ?", row.id);
	}
}

type Asked = Suggestion["scope"];
/** A first quota or two for the plan a person says they have. The amount is theirs to fill in. */
export function suggest(hub: Hub, plan: "claude" | "chatgpt" | "api"): Suggestion[] {
	const now = hub.now().getTime();
	const draft = (label: string, scope: Asked, unit: Unit, span: Span, why: string): Suggestion => ({
		label,
		scope,
		unit,
		span,
		amount: null,
		// A plan is limited by its provider already, so ours only warns.
		hard: unit === "dollars",
		enabled: true,
		resetsAt: null,
		most: mostUsed(hub, { scope, unit, span }, now),
		why,
	});
	if (plan === "api")
		return [
			draft(
				"Budget",
				{ type: "all" },
				"dollars",
				"month",
				"Stops requests that cost money once the month's budget is spent. Models on this machine go on.",
			),
		];
	const [id, name] = plan === "claude" ? (["claude-code", "Claude"] as const) : (["codex", "Codex"] as const);
	const theirs = "The provider doesn't publish the number, so start from what you have used.";
	return [
		draft(
			`${name}, 5 hours`,
			{ type: "source", id },
			"tokens",
			"5h",
			`Plans limit use over 5 hours. ${theirs}`,
		),
		draft(
			`${name}, week`,
			{ type: "source", id },
			"tokens",
			"week",
			`Plans also limit use over a week. Copy the reset time from ${name}'s own usage page. ${theirs}`,
		),
	];
}
