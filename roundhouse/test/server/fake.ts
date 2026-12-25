// A provider that needs no network. The last user message says what it does.
import { setTimeout as wait } from "node:timers/promises";
import {
	type Adapter,
	type AdapterEvent,
	type Call,
	ProviderError,
} from "../../src/server/providers/adapter.ts";
import type { Message } from "../../src/shared/llm.ts";

export const said = (message: Message | undefined) =>
	(message?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");

/**
 * "fail:CODE" throws, but only for models named *flaky*. "call:NAME {json}" calls a tool. "slow" writes until stopped.
 * "write:N" writes about N words of markdown, some 3,000 a second.
 * Anything else comes back as "MODEL heard: TEXT". `calls` keeps what it was sent.
 */
export function fake(
	script?: (call: Call, name: string) => AdapterEvent[] | AsyncIterable<AdapterEvent> | undefined,
) {
	const calls: (Call & { name: string; provider: string })[] = [];
	const adapter: Adapter = {
		async *stream(target, call) {
			calls.push({ ...call, name: target.name, provider: target.provider });
			const scripted = script?.(call, target.name);
			if (scripted) {
				yield* scripted;
				return;
			}
			const text = said(call.messages.findLast((message) => message.role === "user"));
			const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
			const fail = /fail:(\w+)/.exec(text);
			if (fail && target.name.includes("flaky"))
				throw new ProviderError(fail[1] as "timeout", `Pretend ${fail[1]}.`);
			const tool = /call:(\w+) (\{.*\})/.exec(text);
			if (tool && call.messages.at(-1)?.role === "user") {
				const event = {
					type: "tool_call" as const,
					id: "call_1",
					name: tool[1]!,
					args: JSON.parse(tool[2]!),
				};
				yield event;
				yield { type: "done", stop: "tool", usage, message: { role: "assistant", content: [event] } };
				return;
			}
			if (text.includes("slow")) {
				for (;;) {
					yield { type: "text", text: "and " };
					await wait(20, undefined, { signal: call.signal });
				}
			}
			const many = Number(/write:(\d+)/.exec(text)?.[1] ?? 0);
			if (many) {
				const part =
					"## A part\n\nSome **bold** words and `code` in a paragraph that goes on for a while.\n\n- one\n- two\n\n```js\nlet a = 1;\n```\n\n";
				const whole = part.repeat(Math.ceil(many / 25));
				for (let at = 0; at < whole.length; at += 40) {
					yield { type: "text", text: whole.slice(at, at + 40) };
					if (at % 400 === 0) await wait(20, undefined, { signal: call.signal });
				}
				yield {
					type: "done",
					stop: "end",
					usage,
					message: { role: "assistant", content: [{ type: "text", text: whole }] },
				};
				return;
			}
			const answer = `${target.name} heard: ${text}`;
			for (const word of answer.split(/(?<= )/)) yield { type: "text", text: word };
			yield {
				type: "done",
				stop: "end",
				usage,
				message: { role: "assistant", content: [{ type: "text", text: answer }] },
			};
		},
		async list() {
			return [{ name: "good" }, { name: "small" }];
		},
	};
	return { adapter, calls };
}
