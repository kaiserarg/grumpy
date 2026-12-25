// What a person said the router got wrong, and what follows from it: requests like that one are read right from then on.
import { type Kind, kindNames, type RunRequest } from "../../shared/llm.ts";
import type { Correction } from "../../shared/routing.ts";
import type { Hub } from "../hub.ts";
import { askOf, type Read, readKind } from "./kind.ts";
import { moveFeedback } from "./learn.ts";
import { asked } from "./signs.ts";

/** Enough to know it by, and to show. */
const longest = 400;
const most = 500;
/** The words that both share, out of all the words of the two. */
const alike = 0.6;
/** Said in every other request, so sharing them means nothing. */
const common = new Set(
	"a an and are as at be but by can could do does for from give have how i in is it its me my of on or our please should so some that the then there this to was we what when which who why will with would you your".split(
		" ",
	),
);

const normal = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, longest);
const wordsOf = (text: string) =>
	new Set((normal(asked(text)).match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !common.has(word)));

export const corrections = (hub: Hub): Correction[] =>
	hub.db.all<Correction>("SELECT id, kind, ask, at FROM route_corrections ORDER BY at DESC, id DESC");

/** What was said about a request like this one: the same words, or nearly. */
export function corrected(hub: Hub, ask: string): Read | undefined {
	const all = corrections(hub);
	if (!all.length) return;
	const same = normal(ask);
	const words = wordsOf(ask);
	let best: { of: Correction; share: number } | undefined;
	for (const one of all) {
		let share = one.ask === same ? 2 : 0;
		// Two words in common say nothing: "fix this" is said about everything.
		if (!share && words.size >= 3) {
			const theirs = wordsOf(one.ask);
			const both = [...words].filter((word) => theirs.has(word)).length;
			share = both < 3 ? 0 : both / (words.size + theirs.size - both);
		}
		if (share >= alike && share > (best?.share ?? 0)) best = { of: one, share };
	}
	if (!best) return;
	const { kind, ask: theirs } = best.of;
	const short = theirs.length > 60 ? `${theirs.slice(0, 59).trimEnd()}…` : theirs;
	return { kind, because: `You said that “${short}” is ${kindNames[kind].toLowerCase()}.` };
}

/** What kind of work a request is, with everything the person said taken into account. */
export const kindFor = (hub: Hub, request: RunRequest): Read =>
	readKind(request, (ask) => corrected(hub, ask));

/** Remembers that requests like this are of this kind. */
export function correct(hub: Hub, ask: string, kind: Kind) {
	hub.db.tx(() => {
		hub.db.run(
			`INSERT INTO route_corrections (kind, ask, at) VALUES (?, ?, ?)
			ON CONFLICT (ask) DO UPDATE SET kind = excluded.kind, at = excluded.at`,
			kind,
			normal(ask),
			hub.now().toISOString(),
		);
		hub.db.run(
			"DELETE FROM route_corrections WHERE id NOT IN (SELECT id FROM route_corrections ORDER BY at DESC, id DESC LIMIT ?)",
			most,
		);
	});
	hub.bus.tell("settings", "routing");
}

/**
 * The same, said about an answer in Chat. What was thought of that answer then counts for the right kind too.
 * False when the question isn't kept: only Chat keeps what was asked.
 */
export function correctAnswer(hub: Hub, ledger: number, kind: Kind): boolean {
	const row = hub.db.get<{ body: string }>(
		`SELECT q.body FROM messages a JOIN messages q ON q.conversation = a.conversation AND q.id < a.id
		WHERE a.ledger = ? AND json_extract(q.body, '$.role') = 'user' ORDER BY q.id DESC LIMIT 1`,
		ledger,
	);
	const ask = row && askOf(JSON.parse(row.body));
	if (!ask) return false;
	correct(hub, ask, kind);
	moveFeedback(hub, ledger, kind);
	return true;
}

export function forgetCorrection(hub: Hub, id: number): boolean {
	const { changes } = hub.db.run("DELETE FROM route_corrections WHERE id = ?", id);
	hub.bus.tell("settings", "routing");
	return changes > 0;
}

/** The model a person wants for this kind of work. */
export const pickOf = (hub: Hub, kind: Kind): string | null =>
	hub.db.get<{ model: string }>("SELECT model FROM route_picks WHERE kind = ?", kind)?.model ?? null;

export function setPick(hub: Hub, kind: Kind, model: string | null) {
	if (model)
		hub.db.run(
			"INSERT INTO route_picks (kind, model) VALUES (?, ?) ON CONFLICT (kind) DO UPDATE SET model = excluded.model",
			kind,
			model,
		);
	else hub.db.run("DELETE FROM route_picks WHERE kind = ?", kind);
	hub.bus.tell("settings", "routing");
}
