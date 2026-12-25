// The one place to ask what is true. A subject has one answer; everything else is only the way to it.

import { entry, short } from "./recall.ts";
import { oneLine, tokensIn } from "./text.ts";
import type { Answer, Piece, Standing } from "./types.ts";

/** Every piece, and those that count now. */
export type Known = { all: Standing[]; open: Standing[] };

/** Enough for some hundred subjects. A bigger project is read by area. */
const OUTLINE = 4000;

export const areaOf = (piece: Piece) => piece.slot?.split(".")[0] ?? "";
const isQuestion = ({ piece }: Standing) => piece.kind === "question";
const isWide = ({ piece }: Standing) => piece.scope === "project";
const newestFirst = (a: Standing, b: Standing) => (a.piece.on < b.piece.on ? 1 : -1);
/** By subject, and what has none after that. */
export const inOrder = (a: Standing, b: Standing) =>
	(a.piece.slot ?? "\uffff") < (b.piece.slot ?? "\uffff")
		? -1
		: (a.piece.slot ?? "\uffff") > (b.piece.slot ?? "\uffff")
			? 1
			: newestFirst(b, a);

/** Code that gives another value for the subject than what was decided. */
export function differing(decided: Standing[], open: Standing[]): Standing[] {
	const values = new Map(decided.flatMap(({ piece }) => (piece.value ? [[piece.slot, piece.value]] : [])));
	return open.filter(
		({ piece }) =>
			!piece.scope &&
			piece.value !== undefined &&
			values.has(piece.slot) &&
			values.get(piece.slot) !== piece.value,
	);
}

export async function answer(
	asked: string,
	{ all, open }: Known,
	byWords: () => Promise<Standing[]>,
	project: string,
): Promise<Answer> {
	const words = oneLine(asked);
	const slot = words.toLowerCase().replace(/[?.]+$/, "");
	const settled = open.filter((one) => !isQuestion(one));
	const wide = settled.filter(isWide);
	const questions = open.filter((one) => isQuestion(one) && isWide(one));
	const give = (by: Answer["by"], found: Standing[], about: Standing[], before: Standing[] = []): Answer => {
		const differs = differing(found, settled);
		return {
			by,
			found,
			questions: about,
			differs,
			before,
			text: write(by, words, found, about, differs, before, project),
		};
	};

	if (!slot) return give("all", wide.sort(inOrder), questions);

	const exact = [...wide, ...settled].filter(({ piece }) => piece.slot?.toLowerCase() === slot);
	const asking = questions.filter(({ piece }) => piece.slot === slot);
	if (exact.length || asking.length) {
		// What was decided goes before what some code happens to say.
		const found = exact.some(isWide) ? exact.filter(isWide).slice(0, 1) : [...new Set(exact)];
		const ids = new Set(found.map(({ piece }) => piece.id));
		const about = questions.filter((one) => asking.includes(one) || one.piece.from.some((id) => ids.has(id)));
		const before = all
			.filter(
				({ piece, state }) =>
					piece.scope && piece.slot === slot && piece.kind !== "question" && state === "replaced",
			)
			.sort(newestFirst);
		return give("subject", found, about, before);
	}

	const under = (one: Standing) => one.piece.slot?.toLowerCase().startsWith(`${slot}.`);
	const area = wide.filter(under).sort(inOrder);
	const waiting = questions.filter(under);
	if (area.length || waiting.length) return give("area", area, waiting);

	if (/^[\w-]+(?:\.[\w-]+)+$/.test(slot)) {
		// Whoever names a subject must not take something close to it for the answer.
		const none = give("subject", [], []);
		const near = wide.filter(({ piece }) => piece.slot && areaOf(piece) === slot.split(".")[0]).sort(inOrder);
		const names = near.slice(0, 20).map(({ piece }) => piece.slot);
		return names.length ? { ...none, text: `${none.text}\n\nSettled near it: ${names.join(", ")}.` } : none;
	}

	const found = await byWords();
	const ids = new Set(found.map(({ piece }) => piece.id));
	const near = questions.filter(({ piece }) => !ids.has(piece.id) && piece.from.some((id) => ids.has(id)));
	return give(
		"words",
		found.filter((one) => !isQuestion(one)),
		[...found.filter(isQuestion), ...near],
	);
}

function write(
	by: Answer["by"],
	words: string,
	found: Standing[],
	questions: Standing[],
	differs: Standing[],
	before: Standing[],
	project: string,
): string {
	const blocks: string[] = [];
	const add = (head: string, list: string[]) => {
		if (list.length) blocks.push(`${head}\n${list.join("\n")}`);
	};
	const named = (one: Standing) => {
		const text = entry(one, false);
		const { slot } = one.piece;
		return slot && one.piece.by.trust !== "outside" ? text.replace("] ", `] ${slot}: `) : text;
	};

	if (by === "subject" && found.length === 1) {
		const one = found[0]!;
		const { piece } = one;
		const more = [
			...(piece.why ? [`  why: ${oneLine(piece.why)}`] : []),
			...(piece.against ?? []).map((item) => `  turned down: ${item}`),
			...(piece.sources ?? []).map((item) => `  source: ${item}`),
			`  ${piece.scope ? "decided" : "learned"} ${piece.on.slice(0, 10)} by ${oneLine(piece.by.agent)}`,
		];
		blocks.push([named(one), ...more].join("\n"));
	} else if (by === "subject" && !found.length) blocks.push(`Nobody has settled ${words} yet.`);
	else if (!found.length && !questions.length)
		blocks.push(
			by === "all" ? `Nothing is decided in ${project} yet.` : `Nothing is known about "${words}" yet.`,
		);
	else {
		let spent = 0;
		const lines: string[] = [];
		for (const one of found) {
			const line = named(one);
			spent += tokensIn(line);
			if (spent > OUTLINE) break;
			lines.push(line);
		}
		if (lines.length < found.length) {
			const areas = new Map<string, number>();
			for (const { piece } of found)
				areas.set(areaOf(piece) || "(no subject)", (areas.get(areaOf(piece) || "(no subject)") ?? 0) + 1);
			lines.push(
				`${found.length - lines.length} more. Ask by area: ${[...areas].map(([name, n]) => `${name} (${n})`).join(", ")}.`,
			);
		}
		add(
			by === "all"
				? `What is true in ${project}:`
				: by === "area"
					? `About ${words}:`
					: "Closest to what you ask:",
			lines,
		);
	}
	add("Open questions:", questions.slice(0, 20).map(named));
	add("The code says something else:", differs.map(named));
	add(
		"Before that:",
		before
			.slice(0, 5)
			.map(
				({ piece }) =>
					`[${short(piece.id)}] until it was replaced, from ${piece.on.slice(0, 10)}: ${oneLine(piece.claim)}`,
			),
	);
	return blocks.join("\n\n");
}
