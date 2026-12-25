import type { Part, RunRequest } from "../../shared/llm.ts";

/** Chinese, Japanese, Korean and the like take about a token for each character, not a quarter. */
const dense = /[\u0900-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uffef]/g;
export const sizeOf = (text: string) => text.length + 3 * (text.match(dense)?.length ?? 0);

const lengthOf = (part: Part): number => {
	if (part.type === "text" || part.type === "thinking") return sizeOf(part.text);
	if (part.type === "tool_call") return part.name.length + JSON.stringify(part.args ?? null).length;
	if (part.type === "tool_result") return sizeOf(part.content);
	return 6000; // an image is around 1,500 tokens, whatever its size in bytes
};

/** Four characters a token is close for English and code. `sizeOf` makes up for scripts where it isn't. */
export const tokensIn = (characters: number) => Math.ceil(characters / 4);

/** About how much a request will use, before it runs. The answer is a guess: most are shorter than 1,000 tokens. */
export function estimate(request: Pick<RunRequest, "messages" | "tools" | "maxOutput">) {
	let characters = request.tools?.length ? JSON.stringify(request.tools).length : 0;
	for (const message of request.messages) for (const part of message.content) characters += lengthOf(part);
	return { input: tokensIn(characters), output: Math.min(request.maxOutput ?? 1000, 1000) };
}
