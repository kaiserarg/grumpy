// Pages for people, written from the memory by a model or by hand. A page is what was said once: every statement names
// its facts, and reading it says how those stand now. It is never itself a fact, so nothing can rest on it.

import { randomBytes } from "node:crypto";
import { blocksOf, citesIn, textOf } from "./blocks.ts";
import type { Event, Id, ListedPage, Page, PageFact, Standing, State } from "./types.ts";

type Written = Extract<Event, { t: "page" }>;
export const MOST = 20_000;

/** The last version of each page that nobody deleted, the newest first. */
export function pagesIn(events: readonly Event[]): (Written & { versions: number })[] {
	const pages = new Map<string, Written & { versions: number }>();
	for (const event of events) {
		if (event.t === "page")
			pages.set(event.page, { ...event, versions: (pages.get(event.page)?.versions ?? 0) + 1 });
		if (event.t === "unpage") pages.delete(event.page);
	}
	return [...pages.values()].sort((a, b) => (a.on < b.on ? 1 : -1));
}

/** A name that can be typed and put in an address, and that no two pages get. */
export function pageId(title: string): string {
	const words = title
		.normalize("NFKD")
		.toLowerCase()
		.replace(/\p{M}/gu, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return `${words || "page"}-${randomBytes(2).toString("hex")}`;
}

/** The statements that name no fact. */
export const unsourced = (body: string) =>
	blocksOf(body)
		.filter(({ backed }) => !backed)
		.map(textOf);
export const cited = (body: string) => citesIn(body);

/** How facts that stood some way when they were used stand now. */
type Now = Pick<PageFact, "now" | "because" | "newer">;
export function factsNow<T extends { id: Id; state: State }>(kept: T[], now: Map<Id, Standing>): (T & Now)[] {
	return kept.map((one): T & Now => {
		const stand = now.get(one.id);
		// Nobody can tell from here, so there is nothing to tell.
		if (stand?.cause?.away) return { ...one, now: one.state };
		const newer = stand?.state === "replaced" ? last(stand, now) : undefined;
		return {
			...one,
			// Gone from the memory altogether, as after a restored backup.
			now: stand?.state ?? "withdrawn",
			...(stand?.because && { because: stand.because }),
			...(newer && { newer: { id: newer.piece.id, claim: newer.piece.claim } }),
		};
	});
}
/** What took its place, and the place of that, up to the one that counts now. */
function last(from: Standing, all: Map<Id, Standing>): Standing | undefined {
	let at: Standing | undefined;
	const seen = new Set([from.piece.id]);
	for (let next = from.cause?.pieces?.[0]; next && !seen.has(next); next = at?.cause?.pieces?.[0]) {
		const found = all.get(next);
		if (!found) break;
		at = found;
		seen.add(next);
		if (at.state !== "replaced") break;
	}
	return at;
}
/** That a fact in doubt holds after all is no news for who reads what was made of it. */
export const hasChanged = ({ state, now }: Pick<PageFact, "state" | "now">) =>
	state !== now && now !== "holds";

export function listed(page: Written & { versions: number }, now: Map<Id, Standing>): ListedPage {
	return {
		page: page.page,
		title: page.title,
		...(page.question && { question: page.question }),
		on: page.on,
		by: page.by,
		versions: page.versions,
		changed: factsNow(page.cites, now).filter(hasChanged).length,
	};
}
export function opened(page: Written & { versions: number }, now: Map<Id, Standing>, near: Standing[]): Page {
	const facts = factsNow(page.cites, now).map((fact) => ({
		...fact,
		claim: now.get(fact.id)?.piece.claim ?? "",
	}));
	// These are shown beside the fact they replace.
	const known = new Set<Id>(facts.flatMap(({ id, newer }) => (newer ? [id, newer.id] : [id])));
	return {
		...listed(page, now),
		body: page.body,
		facts,
		fresh: near
			.filter(({ piece }) => piece.on > page.on && !known.has(piece.id))
			.map(({ piece }) => ({ id: piece.id, claim: piece.claim })),
	};
}
