import { type Kind, kindNames, type Message, type RunRequest } from "../../shared/llm.ts";
import learned from "./kinds.json" with { type: "json" };
import { marks, signs } from "./signs.ts";

/** Above this many tokens in the last message, reading is the work, whatever is asked about it. */
const longMessage = 6_000;
/** Pasted text plus a short instruction. Rules look at both ends, where the instruction is. */
const ends = 1_500;

const chars = (message: Message) =>
	message.content.reduce((sum, part) => {
		if (part.type === "text" || part.type === "thinking") return sum + part.text.length;
		if (part.type === "tool_result") return sum + part.content.length;
		if (part.type === "tool_call") return sum + JSON.stringify(part.args ?? "").length;
		return sum;
	}, 0);
const pictures = (message: Message) => message.content.filter((part) => part.type === "image").length;

/**
 * Tokens a request will take in, roughly and on the high side: 3.5 characters each, though English is nearer 4,
 * and one per character for scripts such as Chinese. Pictures count 1,600.
 */
export function estimate(request: Pick<RunRequest, "messages" | "tools" | "format">): number {
	let total = 0;
	for (const message of request.messages) {
		total += chars(message) / 3.5 + pictures(message) * 1_600 + 4;
		for (const part of message.content)
			if (part.type === "text" && part.text.length)
				total += (part.text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0) * 0.7;
	}
	if (request.tools?.length) total += JSON.stringify(request.tools).length / 3.5;
	if (request.format) total += JSON.stringify(request.format).length / 3.5;
	return Math.ceil(total);
}

/** The order of the numbers in kinds.json. */
export const told = ["quick", "writing", "code", "hard", "extract"] as const;
const weights = new Map(Object.entries(learned as Record<string, number[]>));

/** What kind of work this is, and a sentence that says why it was taken for that. */
export type Read = { kind: Kind; because: string };

/** The likeliest kind for a text, by weights learned from examples. `sure` is from 0 to 1. */
export function guess(text: string): Read & { sure: number } {
	const scores = told.map(() => 0);
	const found = marks(text);
	for (const mark of found) {
		const row = weights.get(mark);
		if (row) for (const at of scores.keys()) scores[at]! += row[at]!;
	}
	const best = scores.indexOf(Math.max(...scores));
	const kind = told[best]!;
	const all = scores.reduce((sum, score) => sum + Math.exp(score - scores[best]!), 0);
	// Words alone are poor reasons: "from the word 'the'". The signs are what a person would point at.
	const reasons = found
		.filter((mark) => mark[0] === "S" && mark.slice(1) in signs && (weights.get(mark)?.[best] ?? 0) > 0.15)
		.sort((a, b) => weights.get(b)![best]! - weights.get(a)![best]!)
		.slice(0, 2)
		.map((mark) => mark.slice(1));
	const name = kindNames[kind].toLowerCase();
	return {
		kind,
		sure: 1 / all,
		because: reasons.length
			? `Read as ${name}, from ${reasons.join(" and ")}.`
			: `Read as ${name}, from its words and length.`,
	};
}

/** What a person asked, without the middle of a long text they pasted. */
export function askOf(message: Message): string {
	const whole = message.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("\n")
		.trim();
	return whole.length > ends * 2 ? `${whole.slice(0, ends)}\n${whole.slice(-ends)}` : whole;
}

/**
 * What kind of work a request is. No model call, well under a millisecond. `corrected` knows what a person said about
 * requests like it.
 */
export function readKind(request: RunRequest, corrected?: (ask: string) => Read | undefined): Read {
	if (request.tools?.length) return { kind: "agent", because: "An agent step, because it brings tools." };
	const last = request.messages.findLast((message) => message.role === "user");
	if (!last) return { kind: "quick", because: "Read as a quick question, because nothing was asked." };
	const ask = askOf(last);
	const said = ask && corrected?.(ask);
	if (said) return said;
	if (chars(last) / 4 > longMessage)
		return { kind: "long", because: "Read as long reading, because the message is over 6,000 tokens." };
	// A program's own schema says it outright.
	if (request.format)
		return { kind: "extract", because: "Read as extraction, because it asks for a fixed form." };
	if (!ask) return { kind: "quick", because: "Read as a quick question, because there is only a picture." };
	const read = guess(ask);
	// "Now do the same for the other one" is the same work as the message before it.
	if (ask.length < 80 && followsOn.test(ask) && read.sure < 0.9) {
		const earlier = request.messages.slice(0, request.messages.lastIndexOf(last));
		if (earlier.some((message) => message.role === "user")) {
			const { kind } = readKind({ ...request, messages: earlier.slice(-6) }, corrected);
			return { kind, because: `Read as ${kindNames[kind].toLowerCase()}, like the message before it.` };
		}
	}
	// A page of text with no clear order is mostly reading.
	if (chars(last) / 4 > 1_500 && read.sure < 0.6)
		return { kind: "long", because: "Read as long reading, because the message is over 1,500 tokens." };
	return read;
}
const followsOn =
	/^(?:and|now|also|same|again|do|try|continue|go on|keep going|make it|but|instead|shorter|longer)\b/i;

export const kindOf = (request: RunRequest): Kind => readKind(request).kind;
