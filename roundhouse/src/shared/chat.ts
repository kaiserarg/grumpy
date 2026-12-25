import { z } from "zod";
import type { Decision, ErrorCode, Kind, Stop } from "./llm.ts";

export type Conversation = {
	id: string;
	title: string;
	/** "auto", or a model's id. */
	model: string;
	/** Never leaves this machine. */
	private: boolean;
	updatedAt: string;
	/** An answer is being written right now. */
	writing: boolean;
};

export type ChatMessage = {
	id: number;
	role: "user" | "assistant";
	text: string;
	/** How many images it has. Each is at /api/chat/ID/messages/MESSAGE/images/N. */
	images: number;
	state: "writing" | "done" | "stopped" | "failed";
	error: { code: ErrorCode; message: string; retryAt?: string } | null;
	stop: Stop | null;
	at: string;
	/** The rest is about answers. */
	model: string | null;
	cost: number | null;
	/** A price wasn't known, so `cost` is too low. */
	unpriced: boolean;
	/** False when a subscription or this machine covered it. */
	paid: boolean;
	ms: number | null;
	rating: -1 | 0 | 1;
	/** Words of thinking so far, while there is no text yet. */
	thinking: number;
	/** What it is waiting for, in words, such as a local model that is loading. */
	waiting: string | null;
};

export type Thread = Conversation & {
	messages: ChatMessage[];
	/** Roughly how many tokens the whole conversation takes. */
	tokens: number;
};

/** What the "answers" topic carries: `text` goes at position `at` of message `id`. */
export type Grown = {
	id: number;
	at: number;
	text: string;
	thinking: number;
	model: string | null;
	waiting: string | null;
};

/** What stands behind an answer, for whoever opens it. */
export type Behind = {
	decision: Decision | null;
	/** The answer's row in the ledger, and the kind of work it counts as: not what it was taken for, once corrected. */
	ledger: number | null;
	kind: Kind | null;
	note: string | null;
	thinking: string;
	tokens: { input: number; output: number; cached: number } | null;
	firstMs: number | null;
	totalMs: number | null;
};

export const imageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const maxImages = 8;

const Image = z.object({
	mime: z.enum(imageTypes, "That kind of image can't be sent. Use PNG, JPEG, WebP or GIF."),
	data: z.base64().max(7_000_000, "That image is over 5 MB."),
});
const said = {
	text: z.string().max(4_000_000, "That is too long to send."),
	images: z.array(Image).max(maxImages, `At most ${maxImages} images at once.`).default([]),
};
const something = (value: { text: string; images: unknown[] }) =>
	!!value.text.trim() || !!value.images.length;
const empty = { message: "There is nothing to send.", path: ["text"] };

export const Say = z.object(said).refine(something, empty);
export const Start = z
	.object({ ...said, model: z.string().default("auto"), private: z.boolean().default(false) })
	.refine(something, empty);
export const Change = z.object({
	title: z.string().trim().min(1, "A conversation needs a name.").max(200).optional(),
	model: z.string().optional(),
	private: z.boolean().optional(),
});
/** `model`: this one, for this answer only. `another`: any but those that already tried. */
export const Again = z.object({ model: z.string().optional(), another: z.boolean().optional() });
export const Edit = z.object({ text: z.string().max(4_000_000) });
export const Undo = z.object({ cut: z.string() });
export const Rate = z.object({ rating: z.union([z.literal(-1), z.literal(0), z.literal(1)]) });

/** A guess that is right to within a quarter for English and code. An image counts as 1,500. */
export const roughTokens = (characters: number, images = 0) => Math.ceil(characters / 3.8) + images * 1500;

const greeting =
	/^(?:(?:hi|hey|hello|good (?:morning|afternoon|evening))(?: there| claude| everyone)?[\s,.!:-]+|(?:please|ok|okay|so|well)[\s,]+|(?:can|could|would|will) you (?:please |kindly )?(?=\w{3})|i(?:'d| would) like you to |i (?:want|need) you to )/i;

/** A conversation's name, by rule: the first thing asked, without the politeness and the markup. */
export function titleOf(all: string): string {
	const text = all.slice(0, 5000); // a name never needs more, and a whole pasted file could take minutes here
	const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "\n");
	const lines = (prose.trim() ? prose : text.replace(/```\w*/g, "")).split("\n");
	let line =
		lines
			.map((one) =>
				one
					.replace(/^[\s#>*+\-|]+/, "")
					.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
					.replace(/[*_`]{1,3}(\S(?:.*?\S)?)[*_`]{1,3}/g, "$1")
					.replace(/\s+/g, " ")
					.trim(),
			)
			.find((one) => /[\p{L}\p{N}]/u.test(one) && one.replace(greeting, "").trim()) ?? "";
	for (let before = ""; before !== line; ) {
		before = line;
		const rest = line.replace(greeting, "");
		if (rest.trim()) line = rest;
	}
	const sentence = /^.{12,}?[.?!](?=\s)/u.exec(line)?.[0] ?? line;
	let title = sentence.replace(/[\s.,:;!]+$/, "");
	if (title.length > 64) {
		const short = title.slice(0, 64);
		const space = short.lastIndexOf(" ");
		title = `${short.slice(0, space > 30 ? space : 63).replace(/[\s.,:;]+$/, "")}…`;
	}
	return title ? title[0]!.toUpperCase() + title.slice(1) : "Untitled";
}
