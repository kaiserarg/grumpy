// Where everything goes on the map. No page here, so it can be tested.
// Left to right: what a thing rests on is left of it. Top to bottom: one lane for each area.

import type { Id, Standing } from "../types.ts";

export type Link = { from: Id; to: Id; type: "rests" | "asks" | "differs" };
export type Card = { id: Id; one: Standing; lane: string; x: number; y: number };
export type Lane = { name: string; y: number; height: number };
export type Drawing = { cards: Card[]; lanes: Lane[]; links: Link[]; width: number; height: number };

export const CARD = { width: 232, height: 84, across: 76, down: 14 };
const HEAD = 40;
const LANE_GAP = 28;

const counts = (one: Standing) => one.state === "holds" || one.state === "check" || one.state === "shaken";
const OTHER = "Other";

/** What to call the row a piece is in: its area, or the repository for what is about code. */
export function laneOf({ piece }: Standing, repos: Record<string, string>): string {
	if (!piece.scope) return piece.repo ? `Code: ${repos[piece.repo] ?? "elsewhere"}` : "Code";
	return piece.slot?.split(".")[0] || OTHER;
}

/** The answer now: for one that was replaced, the one that took its place. */
export function successor(all: ReadonlyMap<Id, Standing>, id: Id): Id {
	const seen = new Set([id]);
	for (const at of seen) {
		const one = all.get(at);
		const next = one?.state === "replaced" ? one.cause?.pieces?.[0] : undefined;
		if (next === undefined) return at;
		seen.add(next);
	}
	return id;
}

/** What rests on what, what asks about what, and where code says something else than was decided. */
export function linksOf(pieces: Standing[], all: Standing[] = pieces): Link[] {
	const every = new Map(all.map((one) => [one.piece.id, one]));
	const here = new Map(pieces.map((one) => [one.piece.id, one.piece]));
	const answers = new Map(
		pieces.flatMap(({ piece }) =>
			piece.scope && piece.slot && piece.kind !== "question" ? [[piece.slot, piece] as const] : [],
		),
	);
	const links: Link[] = [];
	for (const { piece } of pieces) {
		const asks = piece.kind === "question";
		const about = new Set(
			piece.from.map((id) => successor(every, id)).filter((id) => here.has(id) && id !== piece.id),
		);
		const answer = piece.slot === undefined ? undefined : answers.get(piece.slot);
		if (asks && answer) about.add(answer.id);
		for (const from of about) links.push({ from, to: piece.id, type: asks ? "asks" : "rests" });
		if (
			!piece.scope &&
			answer?.value !== undefined &&
			piece.value !== undefined &&
			answer.value !== piece.value
		)
			links.push({ from: answer.id, to: piece.id, type: "differs" });
	}
	return links;
}

/** Everything that this one leans on, or that leans on it. */
export function reach(links: Link[], start: Id, way: "up" | "down"): Set<Id> {
	const next = new Map<Id, Id[]>();
	for (const { from, to } of links) {
		const [a, b] = way === "down" ? [from, to] : [to, from];
		next.set(a, [...(next.get(a) ?? []), b]);
	}
	const seen = new Set([start]);
	for (const id of seen) for (const other of next.get(id) ?? []) seen.add(other);
	seen.delete(start);
	return seen;
}

export function draw(
	all: Standing[],
	repos: Record<string, string> = {},
	/** Also notes about code that no decision has to do with. */
	everything = false,
): Drawing {
	const current = all.filter(counts);
	const wide = new Set(current.filter(({ piece }) => piece.scope).map(({ piece }) => piece.id));
	const every = linksOf(current, all);
	const tied = new Set(wide);
	for (const id of wide) for (const other of reach(every, id, "down")) tied.add(other);
	for (const id of wide) for (const other of reach(every, id, "up")) tied.add(other);
	const pieces = everything ? current : current.filter(({ piece }) => tied.has(piece.id));
	const shown = new Set(pieces.map(({ piece }) => piece.id));
	const links = every.filter(({ from, to }) => shown.has(from) && shown.has(to));

	// The longest way down to something that rests on nothing. A circle is cut where we come back to it.
	const under = new Map<Id, Id[]>();
	for (const { from, to } of links) under.set(to, [...(under.get(to) ?? []), from]);
	const column = new Map<Id, number>();
	const open = new Set<Id>();
	const depth = (id: Id): number => {
		const known = column.get(id);
		if (known !== undefined) return known;
		if (open.has(id)) return -1;
		open.add(id);
		const own = Math.max(-1, ...(under.get(id) ?? []).map(depth)) + 1;
		open.delete(id);
		column.set(id, own);
		return own;
	};
	for (const id of shown) depth(id);

	const byLane = new Map<string, Standing[]>();
	for (const one of pieces) {
		const lane = laneOf(one, repos);
		byLane.set(lane, [...(byLane.get(lane) ?? []), one]);
	}
	// Code comes last, and what has no subject just before it.
	const rank = (name: string) => (/^Code\b/.test(name) ? 2 : name === OTHER ? 1 : 0);
	const names = [...byLane.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));

	const cards: Card[] = [];
	const lanes: Lane[] = [];
	const placed = new Map<Id, number>();
	let top = 0;
	let widest = 0;
	for (const name of names) {
		const columns = new Map<number, Standing[]>();
		for (const one of byLane.get(name)!) {
			const at = column.get(one.piece.id)!;
			columns.set(at, [...(columns.get(at) ?? []), one]);
		}
		let rows = 0;
		for (const at of [...columns.keys()].sort((a, b) => a - b)) {
			// Beside what it rests on, so lines cross less.
			const pull = (one: Standing) => {
				const above = (under.get(one.piece.id) ?? []).flatMap((id) => placed.get(id) ?? []);
				return above.length ? above.reduce((sum, y) => sum + y, 0) / above.length : Number.POSITIVE_INFINITY;
			};
			const order = columns
				.get(at)!
				.map((one) => ({ one, pull: pull(one), key: `${one.piece.slot ?? "\uffff"} ${one.piece.on}` }))
				.sort((a, b) => (a.pull === b.pull ? (a.key < b.key ? -1 : 1) : a.pull - b.pull));
			for (const [row, { one }] of order.entries()) {
				const x = at * (CARD.width + CARD.across);
				const y = top + HEAD + row * (CARD.height + CARD.down);
				placed.set(one.piece.id, y);
				cards.push({ id: one.piece.id, one, lane: name, x, y });
				widest = Math.max(widest, x + CARD.width);
			}
			rows = Math.max(rows, order.length);
		}
		const height = HEAD + rows * (CARD.height + CARD.down) - CARD.down;
		lanes.push({ name, y: top, height });
		top += height + LANE_GAP;
	}
	return { cards, lanes, links, width: widest, height: Math.max(0, top - LANE_GAP) };
}
