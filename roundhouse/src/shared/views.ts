// Pages written from the memory: a question, an answer in which every statement names its facts, and how those stand now.
import { blocksOf as blocks, citesIn as named } from "crosstie/blocks";
import { z } from "zod";
import type { Id, State } from "./memory.ts";

export const Question = z.object({
	question: z.string().trim().min(1, "Ask something.").max(1000),
	model: z.string().min(1).max(300).default("auto"),
});
export type { Bit, Block } from "crosstie/blocks";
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

/** Facts go by their numbers here. */
const NUMBER = "\\d{1,3}";
export const citesIn = (text: string) => named(text, NUMBER).map(Number);
export const blocksOf = (body: string) => blocks(body, NUMBER);

/** To paste somewhere else: the text, and its facts as a numbered list. */
export const asMarkdown = (view: Pick<View, "body" | "facts" | "madeAt">) =>
	[
		view.body.trim(),
		"---",
		`From the project's memory${view.madeAt ? `, ${view.madeAt.slice(0, 10)}` : ""}:`,
		view.facts.map(({ n, claim }) => `- [${n}] ${claim}`).join("\n"),
	].join("\n\n");
