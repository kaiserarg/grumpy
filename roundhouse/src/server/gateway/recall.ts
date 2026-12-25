// Other programs only send back what their protocol has room for. What a model needs back on top of that, such as its
// signed thinking, is kept here for a while and put back when the same answer comes round again.
import type { Message } from "../../shared/llm.ts";
import { hash } from "../secrets.ts";

const most = 500;

/** Two are the same answer when their words and calls are. A program that changed its history gets no thinking back. */
const print = (thread: string, { content }: Message) =>
	hash(
		JSON.stringify([
			thread,
			content
				.map((part) => (part.type === "text" ? part.text : ""))
				.join("")
				.trim(),
			content.flatMap((part) =>
				part.type === "tool_call" ? [[part.id, part.name, JSON.stringify(part.args)]] : [],
			),
		]),
	);

export class Recall {
	#kept = new Map<string, Message>();

	keep(thread: string, message: Message) {
		if (!message.content.some((part) => part.type === "thinking" && part.opaque)) return;
		const key = print(thread, message);
		this.#kept.delete(key);
		this.#kept.set(key, message);
		if (this.#kept.size > most) this.#kept.delete(this.#kept.keys().next().value!);
	}

	restore(thread: string, messages: Message[]): Message[] {
		if (!this.#kept.size) return messages;
		return messages.map((message) =>
			message.role === "assistant" ? (this.#kept.get(print(thread, message)) ?? message) : message,
		);
	}
}
