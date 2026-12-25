// OpenAI's Responses API, without its memory: nothing is stored there, and the whole conversation goes along each time.
import type { Message, Part, Stop, Usage } from "../../shared/llm.ts";
import { type AdapterEvent, type Call, ProviderError, type Target } from "./adapter.ts";
import { guessUsage, readArgs, soften, strict, writeArgs } from "./calls.ts";
import { address, type Caller, parse } from "./wire.ts";

type Item = Record<string, unknown> & {
	type?: string;
	call_id?: string;
	name?: string;
	arguments?: string;
	phase?: string | null;
	content?: { type?: string; text?: string; refusal?: string }[];
	summary?: { text?: string }[];
};
type Event = {
	type?: string;
	delta?: string;
	summary_index?: number;
	item?: Item;
	error?: unknown;
	response?: {
		error?: unknown;
		incomplete_details?: { reason?: string } | null;
		usage?: {
			input_tokens?: number;
			output_tokens?: number;
			input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
		} | null;
	};
};

export async function* responses(caller: Caller, target: Target, call: Call): AsyncGenerator<AdapterEvent> {
	const sent = await caller.send(address(target.baseUrl, "/responses"), request(target, call), soften);
	if (sent.limits.length) yield { type: "limits", limits: sent.limits };
	if (sent.failed) throw sent.failed;

	const content: Part[] = [];
	const opaque = (block: unknown) => ({ provider: target.provider, model: target.name, block });
	let usage: Usage | null = null;
	let refused = false;
	let stop: Stop | null = null;
	for await (const data of sent.frames) {
		const event = parse(data) as Event | undefined;
		switch (event?.type) {
			case "response.output_text.delta":
			case "response.refusal.delta":
				sent.pace.writing = true;
				refused ||= event.type === "response.refusal.delta";
				if (event.delta) yield { type: "text", text: event.delta };
				break;
			case "response.reasoning_summary_part.added":
				if (event.summary_index) yield { type: "thinking", text: "\n\n" };
				break;
			case "response.reasoning_summary_text.delta":
				if (event.delta) yield { type: "thinking", text: event.delta };
				break;
			case "response.output_item.done": {
				const item = event.item ?? {};
				if (item.type === "reasoning") {
					const text = (item.summary ?? []).map((part) => part.text ?? "").join("\n\n");
					content.push({ type: "thinking", text, opaque: opaque(item) });
				} else if (item.type === "message") {
					// Told apart by "phase": a remark on the way, or the answer. Losing it makes the model stop early.
					if (item.phase)
						content.push({
							type: "thinking",
							text: "",
							opaque: opaque({ type: "phase", phase: item.phase }),
						});
					const text = (item.content ?? []).map((part) => part.text ?? part.refusal ?? "").join("");
					if (text) content.push({ type: "text", text });
				} else if (item.type === "function_call") {
					const args = readArgs(item.arguments ?? "");
					// Cut off by the output limit, not a mistake of the model.
					if (item.status === "incomplete") break;
					content.push({ type: "tool_call", id: item.call_id ?? "", name: item.name ?? "", args });
				}
				break;
			}
			case "error":
				throw caller.problem(event.error ?? event);
			case "response.failed":
				throw caller.problem(event.response?.error ?? "");
			case "response.completed":
			case "response.incomplete": {
				const counted = event.response?.usage;
				if (counted) {
					const cacheRead = counted.input_tokens_details?.cached_tokens ?? 0;
					const cacheWrite = counted.input_tokens_details?.cache_write_tokens ?? 0;
					usage = {
						input: Math.max(0, (counted.input_tokens ?? 0) - cacheRead - cacheWrite),
						output: counted.output_tokens ?? 0,
						cacheRead,
						cacheWrite,
					};
				}
				const why = event.response?.incomplete_details?.reason;
				stop =
					refused || why === "content_filter"
						? "refusal"
						: event.type === "response.incomplete"
							? "length"
							: "end";
				break;
			}
		}
		if (stop) break;
	}
	if (!stop) throw new ProviderError("unknown", `${caller.name} hung up before the answer was finished.`);
	let called = false;
	for (const part of content)
		if (part.type === "tool_call") {
			called = true;
			yield part;
		}
	const message: Message = { role: "assistant", content };
	yield {
		type: "done",
		stop: called ? "tool" : stop,
		message,
		usage: usage ?? guessUsage(call.messages, message),
		...(!called && stop === "refusal" ? { note: `${caller.name} declined this.` } : {}),
	};
}

function request(target: Target, call: Call): Record<string, unknown> {
	const thinks = /^(o\d|gpt-([5-9]|\d\d))/.test(target.name) && !target.name.includes("chat");
	return {
		model: target.name,
		input: history(target, call.messages),
		stream: true,
		store: false,
		// Sends requests that start the same to the same machine there, where their beginning is cached.
		...(call.thread ? { prompt_cache_key: call.thread } : {}),
		...(call.maxOutput ? { max_output_tokens: Math.max(16, call.maxOutput) } : {}),
		...(thinks || call.effort
			? { reasoning: { ...(call.effort ? { effort: call.effort } : {}), summary: "auto" } }
			: {}),
		...(call.tools?.length
			? {
					tools: call.tools.map(({ name, description, schema }) => ({
						type: "function",
						name,
						description,
						parameters: schema,
						strict: false,
					})),
				}
			: {}),
		...(call.format
			? { text: { format: { type: "json_schema", ...call.format, strict: strict(call.format.schema) } } }
			: {}),
	};
}

function history(target: Target, messages: Message[]) {
	const input: Record<string, unknown>[] = [];
	for (const { role, content } of messages) {
		let phase: unknown;
		let parts: unknown[] = [];
		const flush = () => {
			if (parts.length) input.push({ role: role === "tool" ? "user" : role, content: parts });
			parts = [];
		};
		for (const part of content) {
			if (part.type === "text") {
				if (!part.text) continue;
				if (role === "assistant") input.push({ role, content: part.text, ...(phase ? { phase } : {}) });
				else parts.push({ type: "input_text", text: part.text });
				phase = undefined;
			} else if (part.type === "image")
				parts.push({
					type: "input_image",
					detail: "auto",
					image_url: `data:${part.mime};base64,${part.data}`,
				});
			else if (part.type === "tool_call")
				input.push({
					type: "function_call",
					call_id: part.id,
					name: part.name,
					arguments: writeArgs(part.args),
				});
			else if (part.type === "tool_result")
				input.push({
					type: "function_call_output",
					call_id: part.callId,
					output: part.isError ? `Error: ${part.content}` : part.content,
				});
			else if (part.opaque?.provider === target.provider && part.opaque.model === target.name) {
				const block = part.opaque.block as Item;
				if (block.type === "phase") phase = block.phase;
				else input.push(block);
			}
		}
		flush();
	}
	return input;
}
