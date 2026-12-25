import type { Part, RunRequest } from "../../shared/llm.ts";

const lengthOf = (part: Part): number => {
	if (part.type === "text" || part.type === "thinking") return part.text.length;
	if (part.type === "tool_call") return part.name.length + JSON.stringify(part.args ?? null).length;
	if (part.type === "tool_result") return part.content.length;
	return 6000; // an image is around 1,500 tokens, whatever its size in bytes
};

/** Four characters a token is close for English and code, and too low for some other scripts. */
export const tokensIn = (characters: number) => Math.ceil(characters / 4);

/** About how much a request will use, before it runs. The answer is a guess: most are shorter than 1,000 tokens. */
export function estimate(request: Pick<RunRequest, "messages" | "tools" | "maxOutput">) {
	let characters = request.tools?.length ? JSON.stringify(request.tools).length : 0;
	for (const message of request.messages) for (const part of message.content) characters += lengthOf(part);
	return { input: tokensIn(characters), output: Math.min(request.maxOutput ?? 1000, 1000) };
}
