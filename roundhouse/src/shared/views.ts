// Pages written from the memory: a question, an answer in which every statement names its facts, and how those stand now.
import { z } from "zod";
import type { Id, State } from "./memory.ts";

export const Question = z.object({
	question: z.string().trim().min(1, "Ask something.").max(1000),
	model: z.string().min(1).max(300).default("auto"),
});
export type Question = z.input<typeof Question>;

export type Fact = {
	/** Its number in the text. */
	n: number;
	id: Id;
	/** What it said when the page was written. */
	claim: string;
	state: State;
	/** How it stands now, and what took its place. */
	now: State;
	because?: string;
	newer?: { id: Id; claim: string };
};
export type ListedView = {
	id: string;
	title: string;
	question: string;
	saved: boolean;
	writing: boolean;
	madeAt: string | null;
	/** How many of the facts it cites stand differently now. */
	changed: number;
};
export type View = Omit<ListedView, "changed"> & {
	model: string;
	/** While it is being written, what there is so far. */
	body: string;
	facts: Fact[];
	/** Learned since, and about the same question. */
	fresh: { id: Id; claim: string }[];
	writtenBy: string | null;
	error: string | null;
};

export const hasChanged = ({ state, now }: Pick<Fact, "state" | "now">) => state !== now;

export type Bit = { type: "text" | "strong" | "code"; text: string } | { type: "cite"; n: number[] };
export type Block = { type: "title" | "heading" | "text" | "item"; bits: Bit[]; backed: boolean };

const CITE = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/;
const BITS = new RegExp(`${CITE.source}|\\*\\*(.+?)\\*\\*|\`([^\`]+)\``, "g");
const numbers = (text: string) => text.split(",").map(Number);

export const citesIn = (text: string) => [
	...new Set([...text.matchAll(new RegExp(CITE, "g"))].flatMap((match) => numbers(match[1]!))),
];

/** The heading a model puts over what it found no fact for. */
export const UNKNOWN = "Not in the memory";

/**
 * The few things a page is made of. Not markdown in general: no links, pictures or HTML, so what is in the memory can't
 * put any on the page. `backed` is false for a statement that names no fact.
 */
export function blocksOf(body: string): Block[] {
	const found: { type: Block["type"]; text: string }[] = [];
	let open = false;
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		const heading = /^(#{1,6})\s+(.*)/.exec(line);
		const item = /^(?:[-*•]|\d+[.)])\s+(.*)/.exec(line);
		if (!line || /^([-*_])\1{2,}$/.test(line)) open = false;
		else if (heading) {
			found.push({ type: heading[1] === "#" && !found.length ? "title" : "heading", text: heading[2]! });
			open = false;
		} else if (item) {
			found.push({ type: "item", text: item[1]! });
			open = true;
		} else if (open) found.at(-1)!.text += ` ${line}`;
		else {
			found.push({ type: "text", text: line });
			open = true;
		}
	}
	let unknown = false;
	return found.map(({ type, text }, i) => {
		if (type === "heading") unknown = text.trim().toLowerCase().startsWith(UNKNOWN.toLowerCase());
		const leadsIn = type === "text" && text.endsWith(":") && found[i + 1]?.type === "item";
		const says = type === "text" || type === "item";
		return { type, bits: bitsOf(text), backed: !says || unknown || leadsIn || CITE.test(text) };
	});
}

function bitsOf(text: string): Bit[] {
	const bits: Bit[] = [];
	let from = 0;
	const plain = (to: number) => {
		if (to > from) bits.push({ type: "text", text: text.slice(from, to) });
	};
	for (const match of text.matchAll(BITS)) {
		plain(match.index);
		from = match.index + match[0].length;
		if (match[1]) bits.push({ type: "cite", n: numbers(match[1]) });
		else if (match[2]) {
			// A fact may be named inside the bold part.
			for (const bit of bitsOf(match[2]))
				bits.push(bit.type === "text" ? { type: "strong", text: bit.text } : bit);
		} else bits.push({ type: "code", text: match[3]! });
	}
	plain(text.length);
	return bits;
}

/** To paste somewhere else: the text, and its facts as a numbered list. */
export const asMarkdown = (view: Pick<View, "body" | "facts" | "madeAt">) =>
	[
		view.body.trim(),
		"---",
		`From the project's memory${view.madeAt ? `, ${view.madeAt.slice(0, 10)}` : ""}:`,
		view.facts.map(({ n, claim }) => `- [${n}] ${claim}`).join("\n"),
	].join("\n\n");
