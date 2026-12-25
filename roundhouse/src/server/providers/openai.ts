// Everything that speaks OpenAI's chat completions: Gemini, OpenRouter, Ollama, llama.cpp, LM Studio, vLLM and the like.
// OpenAI itself is asked through its newer Responses API (responses.ts), because its current models only call tools there.
import { randomUUID } from "node:crypto";
import type { Message, Part, Stop, Usage } from "../../shared/llm.ts";
import { type Adapter, type AdapterEvent, type Call, ProviderError, type Target } from "./adapter.ts";
import { guessUsage, readArgs, soften, strict, writeArgs } from "./calls.ts";
import { list } from "./list.ts";
import { responses } from "./responses.ts";
import { Thoughts } from "./thoughts.ts";
import { address, Caller, type Dialect, dialectOf, parse, usualWaits, type Waits } from "./wire.ts";

/** What has to go back with an answer: where its thinking was, and what was attached to its calls. */
type Kept = { field?: string; details?: Detail[]; calls?: Record<string, unknown> };
type Detail = Record<string, unknown> & { type?: string; index?: number };
type Delta = {
	content?: string | { type?: string; text?: string }[] | null;
	refusal?: string | null;
	reasoning_content?: string | null;
	reasoning?: string | null;
	reasoning_details?: Detail[];
	tool_calls?: {
		index?: number;
		id?: string | null;
		function?: { name?: string | null; arguments?: unknown };
		extra_content?: unknown;
	}[];
};
type Chunk = {
	error?: unknown;
	choices?: { delta?: Delta; message?: Delta; finish_reason?: string | null; error?: unknown }[];
	usage?: {
		prompt_tokens?: number;
		completion_tokens?: number;
		total_tokens?: number;
		prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
		prompt_cache_hit_tokens?: number;
	} | null;
};

/** Tests say which provider their server plays, and don't wait two minutes. */
export function openaiAdapter(
	options: { dialect?: (target: Pick<Target, "baseUrl">) => Dialect; waits?: Partial<Waits> } = {},
): Adapter {
	const dialect = options.dialect ?? dialectOf;
	const caller = (target: Omit<Target, "name"> & { name?: string }, signal: AbortSignal) =>
		new Caller(target, dialect(target), signal, { ...usualWaits, ...options.waits });
	return {
		stream(target, call) {
			const line = caller(target, call.signal);
			return line.dialect === "openai" ? responses(line, target, call) : chat(line, target, call);
		},
		list: (target, signal) => list(caller(target, signal)),
	};
}

export const openai = openaiAdapter();

async function* chat(caller: Caller, target: Target, call: Call): AsyncGenerator<AdapterEvent> {
	const sent = await caller.send(
		address(target.baseUrl, "/chat/completions"),
		request(target, call, caller.dialect),
		soften,
	);
	if (sent.limits.length) yield { type: "limits", limits: sent.limits };
	if (sent.failed) throw sent.failed;

	const kept: Kept = {};
	const calls = new Calls();
	const thoughts = new Thoughts();
	let thinking = "";
	let text = "";
	let finish: string | null = null;
	let refused = false;
	let ended = false;
	let usage: Usage | null = null;

	const write = function* (pieces: Iterable<{ type: "text" | "thinking"; text: string }>) {
		for (const piece of pieces) {
			if (!piece.text) continue;
			if (piece.type === "text") text += piece.text;
			else thinking += piece.text;
			yield piece;
		}
	};

	for await (const data of sent.frames) {
		if (data.trim() === "[DONE]") {
			ended = true;
			break;
		}
		const chunk = parse(data) as Chunk | undefined;
		if (!chunk || typeof chunk !== "object") continue;
		const choice = chunk.choices?.[0];
		const error = chunk.error ?? choice?.error;
		if (error) throw caller.problem(error);
		if (chunk.usage) usage = count(chunk.usage);
		if (!choice) continue;
		const delta = choice.delta ?? choice.message ?? {};

		const field = delta.reasoning_content ? "reasoning_content" : "reasoning";
		const thought = delta.reasoning_content || delta.reasoning;
		if (Array.isArray(delta.reasoning_details)) {
			kept.details ??= [];
			for (const detail of delta.reasoning_details) addDetail(kept.details, detail);
		}
		if (typeof thought === "string" && thought) {
			kept.field = field;
			yield* write([{ type: "thinking", text: thought }]);
		}
		const content = Array.isArray(delta.content)
			? delta.content.map((part) => part.text ?? "").join("")
			: delta.content;
		if (content) yield* write(thoughts.push(content));
		if (delta.refusal) {
			refused = true;
			yield* write([{ type: "text", text: delta.refusal }]);
		}
		for (const piece of delta.tool_calls ?? []) calls.add(piece);
		if (choice.finish_reason) finish = choice.finish_reason;
		sent.pace.writing ||= !!(text || thinking || calls.size);
		sent.pace.finished = finish !== null;
	}
	yield* write(thoughts.end());
	if (!ended && !finish)
		throw new ProviderError("unknown", `${caller.name} hung up before the answer was finished.`);
	if (finish === "error") throw caller.problem("");

	const found = calls.read(finish === "length");
	const extras = found.filter(({ extra }) => extra !== undefined);
	if (extras.length) kept.calls = Object.fromEntries(extras.map(({ extra, call: one }) => [one.id, extra]));
	const content: Part[] = [];
	if (thinking || kept.details || kept.calls) {
		const opaque = kept.field || kept.details || kept.calls;
		content.push({
			type: "thinking",
			text: thinking,
			...(opaque ? { opaque: { provider: target.provider, model: target.name, block: kept } } : {}),
		});
	}
	if (text) content.push({ type: "text", text });
	for (const { call: one } of found) {
		yield one;
		content.push(one);
	}
	const message: Message = { role: "assistant", content };
	// Ollama and Gemini may say "stop" and hand over calls all the same.
	const stop: Stop = found.length
		? "tool"
		: refused || finish === "content_filter"
			? "refusal"
			: finish === "length"
				? "length"
				: "end";
	yield {
		type: "done",
		stop,
		message,
		usage: usage ?? guessUsage(call.messages, message),
		...(stop === "refusal" ? { note: `${caller.name} declined this.` } : {}),
	};
}

function count(usage: NonNullable<Chunk["usage"]>): Usage {
	const input = usage.prompt_tokens ?? 0;
	const cacheRead = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
	const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
	return {
		input: Math.max(0, input - cacheRead - cacheWrite),
		// Where thinking isn't in the completion count, only the total has it, and it is paid for.
		output: Math.max(usage.completion_tokens ?? 0, (usage.total_tokens ?? 0) - input),
		cacheRead,
		cacheWrite,
	};
}

/** Pieces of one block come one after another, and have to go back as one. */
function addDetail(details: Detail[], piece: Detail) {
	const last = details.at(-1);
	if (!last || last.type !== piece.type || last.index !== piece.index) {
		details.push({ ...piece });
		return;
	}
	for (const [key, value] of Object.entries(piece)) {
		if (value == null) continue;
		const joins = ["text", "summary", "data"].includes(key) && typeof last[key] === "string";
		last[key] = joins ? `${last[key]}${value}` : value;
	}
}

type Found = { extra: unknown; call: Extract<Part, { type: "tool_call" }> };

class Calls {
	#list: { index?: number; id: string; name: string; args: string; extra?: unknown }[] = [];
	get size() {
		return this.#list.length;
	}

	add(piece: NonNullable<Delta["tool_calls"]>[number]) {
		const id = piece.id ?? "";
		// The index names the call, but some servers leave it out, or number every parallel call 0.
		let one = this.#list.findLast((other) =>
			piece.index === undefined ? !id || other.id === id : other.index === piece.index,
		);
		if (!one || (id && one.id && one.id !== id)) {
			one = { index: piece.index, id, name: "", args: "" };
			this.#list.push(one);
		}
		one.id ||= id;
		const name = piece.function?.name ?? "";
		if (name !== one.name) one.name += name;
		const args = piece.function?.arguments;
		if (typeof args === "string") one.args += args;
		else if (args) one.args = JSON.stringify(args);
		one.extra = piece.extra_content ?? one.extra;
	}

	/** `cut`: the answer ran into its limit, so a call that can't be read is half a call, not a mistake. */
	read(cut: boolean): Found[] {
		return this.#list
			.map(({ id, name, args, extra }) => ({
				extra,
				call: {
					type: "tool_call" as const,
					id: id || `call_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
					name,
					args: readArgs(args),
				},
			}))
			.filter(({ call }) => call.name && !(cut && typeof call.args === "string"));
	}
}

function request(target: Target, call: Call, dialect: Dialect): Record<string, unknown> {
	return {
		model: target.name,
		messages: history(target, call.messages, dialect),
		stream: true,
		stream_options: { include_usage: true },
		max_tokens: call.maxOutput,
		...(call.tools?.length
			? {
					tools: call.tools.map(({ name, description, schema }) => ({
						type: "function",
						function: { name, description, parameters: schema },
					})),
				}
			: {}),
		...(call.format
			? {
					response_format: {
						type: "json_schema",
						json_schema: { ...call.format, strict: strict(call.format.schema) },
					},
				}
			: {}),
		...(call.effort
			? dialect === "openrouter"
				? { reasoning: { effort: call.effort } }
				: {
						reasoning_effort:
							dialect === "other" && /max/.test(call.effort)
								? "high"
								: call.effort === "max"
									? "xhigh"
									: call.effort,
					}
			: {}),
	};
}

function history(target: Target, messages: Message[], dialect: Dialect) {
	const out: Record<string, unknown>[] = [];
	const textOf = (parts: Part[]) =>
		parts.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n\n");
	for (const { role, content } of messages) {
		for (const part of content)
			if (part.type === "tool_result")
				out.push({
					role: "tool",
					tool_call_id: part.callId,
					content: part.isError ? `Error: ${part.content}` : part.content,
				});
		if (role === "tool") continue;
		const text = textOf(content);
		if (role === "system") {
			if (!text) continue;
			const before = out.at(-1);
			// Many local templates take one system message, at the start, and fail on any other.
			if (out.length === 1 && before?.role === "system") before.content = `${before.content}\n\n${text}`;
			else out.push({ role: out.length && target.local ? "user" : "system", content: text });
			continue;
		}
		if (role === "user") {
			const images = content.filter((part) => part.type === "image");
			if (images.length)
				out.push({
					role,
					content: content.flatMap((part): unknown[] =>
						part.type === "text"
							? [{ type: "text", text: part.text }]
							: part.type === "image"
								? [{ type: "image_url", image_url: { url: `data:${part.mime};base64,${part.data}` } }]
								: [],
					),
				});
			else if (text) out.push({ role, content: text });
			continue;
		}
		const calls = content.filter((part) => part.type === "tool_call");
		if (!text && !calls.length) continue;
		const thinking = content.find((part) => part.type === "thinking" && part.opaque);
		const opaque = thinking?.type === "thinking" ? thinking.opaque : undefined;
		const own = opaque?.provider === target.provider && opaque.model === target.name;
		const kept = own ? (opaque.block as Kept) : {};
		out.push({
			role,
			content: text || null,
			...(kept.details
				? { reasoning_details: kept.details }
				: kept.field && thinking?.type === "thinking"
					? { [kept.field]: thinking.text }
					: {}),
			...(calls.length
				? {
						tool_calls: calls.map((one, index) => {
							// Gemini 3 and later refuse a step whose first call has no signature. This is the documented way
							// to say that the call came from another model.
							const extra =
								kept.calls?.[one.id] ??
								(dialect === "gemini" && index === 0
									? { google: { thought_signature: "skip_thought_signature_validator" } }
									: undefined);
							return {
								id: one.id,
								type: "function",
								function: { name: one.name, arguments: writeArgs(one.args) },
								...(extra ? { extra_content: extra } : {}),
							};
						}),
					}
				: {}),
		});
	}
	return out;
}
