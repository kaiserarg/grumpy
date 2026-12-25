import Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import { Stream } from "@anthropic-ai/sdk/streaming";
import type { Effort, Message, Part, Raw, Stop, Usage } from "../../shared/llm.ts";
import {
	type Adapter,
	type AdapterEvent,
	type Billed,
	type Call,
	hubMark,
	type Limit,
	ProviderError,
	type Target,
} from "./adapter.ts";

type Beta = Anthropic.Beta.BetaMessage;
type Block = Anthropic.Beta.BetaContentBlockParam;
type Body = Anthropic.Beta.MessageCreateParamsStreaming;

const fallbackBeta = "server-side-fallback-2026-07-01";
const bindingBeta = "thinking-binding-controls-2026-08-01";
const levels: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** What a model accepts. Sending anything else is a 400, so this follows the docs' table, by family and version. */
type Rules = {
	thinking: "adaptive" | "budget" | "none";
	efforts: Effort[];
	maxOutput: number;
	/** Takes system messages in the middle of a conversation. */
	midSystem: boolean;
	/** The API itself may hand a declined request to another model. */
	fallbacks: boolean;
};

export function rulesFor(name: string, official: boolean): Rules {
	const [, family, major, minor] =
		/^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(name) ?? [];
	if (!family) {
		// "claude-3-…" is old. Any other name on Anthropic's own address is newer than this table.
		const newer = official && !/^claude-(\d|instant)/.test(name);
		return {
			thinking: newer ? "adaptive" : "none",
			efforts: newer ? levels : [],
			maxOutput: newer ? 64_000 : 4096,
			midSystem: false,
			fallbacks: false,
		};
	}
	const version = Number(major) * 10 + Number(minor ?? 0);
	const efforts =
		version >= 47
			? levels
			: version === 46
				? levels.filter((level) => level !== "xhigh")
				: family === "opus" && version === 45
					? levels.slice(0, 3)
					: [];
	const midSystem =
		version >= 55 || (family === "opus" && version >= 48) || family === "fable" || family === "mythos";
	const fallbacks =
		(family === "opus" && version >= 50) ||
		(family === "sonnet" && version >= 55) ||
		family === "fable" ||
		(family === "mythos" && version >= 51);
	return {
		thinking: version >= 46 ? "adaptive" : "budget",
		efforts,
		maxOutput: version >= 46 ? 128_000 : family === "opus" && version < 45 ? 32_000 : 64_000,
		midSystem: official && midSystem,
		fallbacks: official && fallbacks,
	};
}

/** The level asked for, or the nearest one below that this model has. */
const effortFor = (rules: Rules, asked: Effort | undefined) =>
	asked && rules.efforts.findLast((level) => levels.indexOf(level) <= levels.indexOf(asked));

const budgets: Record<Effort, number> = { low: 0, medium: 4096, high: 16_000, xhigh: 32_000, max: 48_000 };

const callId = (id: string) => id.replace(/[^\w-]/g, "_"); // other providers' ids may hold characters this API refuses

function toBlock(part: Part, target: Target): Block | undefined {
	switch (part.type) {
		case "text":
			return part.text.trim() ? { type: "text", text: part.text } : undefined; // blank text is a 400
		case "image":
			return {
				type: "image",
				source: {
					type: "base64",
					media_type: part.mime as Anthropic.Beta.BetaBase64ImageSource["media_type"],
					data: part.data,
				},
			};
		case "tool_call":
			return {
				type: "tool_use",
				id: callId(part.id),
				name: part.name,
				input: part.args && typeof part.args === "object" && !Array.isArray(part.args) ? part.args : {},
			};
		case "tool_result":
			return {
				type: "tool_result",
				tool_use_id: callId(part.callId),
				content: part.content,
				...(part.isError ? { is_error: true } : {}),
			};
		case "thinking":
			return part.opaque?.provider === target.provider && part.opaque.model === target.name
				? (part.opaque.block as Block)
				: undefined;
	}
}

/**
 * History is append-only: what is sent for a message must not depend on what comes after it,
 * or the prompt cache misses and the thinking after it is dropped.
 */
export function toWire(messages: Message[], target: Target, rules: Rules) {
	const blocks = (message: Message) =>
		message.content.map((part) => toBlock(part, target)).filter((block) => block !== undefined);
	const textOf = (message: Message) =>
		message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
	const first = messages.findIndex((message) => message.role !== "system");
	const start = first < 0 ? messages.length : first;
	const system = messages
		.slice(0, start)
		.map(textOf)
		.filter((text) => text.trim());

	const wire: Anthropic.Beta.BetaMessageParam[] = [];
	let waiting: string[] = [];
	for (let at = start; at < messages.length; ) {
		if (messages[at]!.role === "assistant") {
			const content = blocks(messages[at++]!);
			if (!content.some((block) => block.type === "text" || block.type === "tool_use")) continue;
			wire.push({ role: "assistant", content });
			waiting = content.flatMap((block) => (block.type === "tool_use" ? [block.id] : []));
			continue;
		}
		// Everything up to the next answer is one turn: all tool results first, then the rest.
		const from = at;
		while (at < messages.length && messages[at]!.role !== "assistant") at++;
		const turn = messages.slice(from, at);
		const tail = rules.midSystem
			? turn.findLastIndex((message) => message.role !== "system") + 1
			: turn.length;
		const content = turn
			.slice(0, tail)
			.flatMap((message): Block[] =>
				message.role === "system"
					? [{ type: "text", text: `<system-reminder>\n${textOf(message)}\n</system-reminder>` }]
					: blocks(message),
			);
		const results = content.filter((block) => block.type === "tool_result");
		const answered = new Set(results.map((block) => block.tool_use_id));
		// A run that was stopped leaves calls without a result, and the API refuses those.
		const missing = waiting
			.filter((id) => !answered.has(id))
			.map(
				(id): Block => ({
					type: "tool_result",
					tool_use_id: id,
					content: "This call didn't run.",
					is_error: true,
				}),
			);
		waiting = [];
		const all = [...results, ...missing, ...content.filter((block) => block.type !== "tool_result")];
		if (all.length) wire.push({ role: "user", content: all });
		const said = turn
			.slice(tail)
			.map(textOf)
			.filter((text) => text.trim())
			.join("\n\n");
		if (said) wire.push({ role: all.length ? "system" : "user", content: said });
	}
	return { system, wire };
}

function toBody(target: Target, call: Call, official: boolean): Body {
	const rules = rulesFor(target.name, official);
	const { system, wire } = toWire(call.messages, target, rules);
	const cap = target.maxOutput ?? rules.maxOutput;
	const max_tokens = Math.min(call.maxOutput ?? (call.tools?.length ? 128_000 : 64_000), cap);
	const effort = effortFor(rules, call.effort);
	const cache_control = { type: "ephemeral" } as const;

	let thinking: Anthropic.Beta.BetaThinkingConfigParam | undefined;
	if (rules.thinking === "adaptive")
		// drop_block: when an app did change its history, answer without the old reasoning instead of failing.
		thinking = {
			type: "adaptive",
			display: "summarized",
			...(official ? { block_binding: { prefix_mismatch_behavior: "drop_block" } } : {}),
		};
	else if (rules.thinking === "budget" && call.effort) {
		const budget_tokens = Math.min(budgets[call.effort], max_tokens - 1024);
		// In the middle of a tool loop these models want the loop's own thinking back, or none at all.
		const last = wire.at(-1)?.content;
		const looping = Array.isArray(last) && last.some((block) => block.type === "tool_result");
		const before = wire.findLast((message) => message.role === "assistant")?.content;
		const began = Array.isArray(before) && /thinking$/.test(before[0]?.type ?? "");
		if (budget_tokens >= 1024 && (!looping || began)) thinking = { type: "enabled", budget_tokens };
	}

	let format: Anthropic.Beta.BetaJSONOutputFormat | undefined;
	if (call.format)
		try {
			format = { type: "json_schema", schema: transformJSONSchema(call.format.schema) };
		} catch (error) {
			throw new ProviderError(
				"bad_request",
				`The answer's schema can't be used: ${(error as Error).message}`,
			);
		}

	const tools = (call.tools ?? []).map(
		(tool, index, all): Anthropic.Beta.BetaTool => ({
			name: tool.name,
			description: tool.description,
			input_schema: { ...tool.schema, type: "object" },
			...(!system.length && index === all.length - 1 ? { cache_control } : {}),
		}),
	);
	// Writing to the cache costs extra, so the growing end is only marked when more of the conversation will follow.
	const more = call.thread || tools.length || wire.some((message) => message.role === "assistant");
	const betas = [
		...(rules.fallbacks ? [fallbackBeta] : []),
		...(official && thinking?.type === "adaptive" ? [bindingBeta] : []),
	];
	return {
		model: target.name,
		max_tokens,
		messages: wire,
		stream: true,
		...(system.length
			? {
					system: system.map((text, index) => ({
						type: "text" as const,
						text,
						...(index === system.length - 1 ? { cache_control } : {}),
					})),
				}
			: {}),
		...(tools.length ? { tools } : {}),
		...(thinking ? { thinking } : {}),
		...(effort || format
			? { output_config: { ...(effort ? { effort } : {}), ...(format ? { format } : {}) } }
			: {}),
		...(official && more ? { cache_control } : {}),
		...(rules.fallbacks ? { fallbacks: "default" as const } : {}),
		...(betas.length ? { betas } : {}),
	};
}

function clientFor(target: Omit<Target, "name">) {
	if (!target.key && !target.local)
		throw new ProviderError("auth", "This provider has no key yet. Add one on the Models page.");
	return new Anthropic({
		// Always given, so the SDK never looks for a key or a sign-in of its own on this machine.
		apiKey: target.key || "none",
		baseURL: target.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, ""),
		maxRetries: 0, // dispatch moves on to another model instead
		logLevel: "off",
		openTelemetry: false,
	});
}

export function limitsOf(headers: Headers): Limit[] {
	const read = (name: string, unit: Limit["unit"]): Limit | undefined => {
		const get = (field: string) => headers.get(`anthropic-ratelimit-${name}-${field}`);
		const amount = Number(get("limit") ?? Number.NaN);
		const left = Number(get("remaining") ?? Number.NaN);
		const reset = get("reset");
		if (!Number.isFinite(amount) || !Number.isFinite(left) || !reset || Number.isNaN(Date.parse(reset)))
			return;
		return { unit, amount, left, reset, span: "minute" };
	};
	// "tokens" is whichever token limit is tightest right now.
	return [read("requests", "requests"), read("tokens", "tokens") ?? read("input-tokens", "tokens")].filter(
		(limit) => limit !== undefined,
	);
}

function retryAt(error: InstanceType<typeof Anthropic.APIError>): Date | undefined {
	const seconds = Number(error.headers?.get("retry-after") ?? Number.NaN);
	if (Number.isFinite(seconds)) return new Date(Date.now() + seconds * 1000);
	if (error.errorCode === "enforced_spend_limit_reached") {
		const now = new Date();
		return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
	}
}

export function toProblem(error: unknown): ProviderError {
	if (error instanceof ProviderError) return error;
	if (error instanceof Anthropic.APIUserAbortError) return new ProviderError("stopped", "Stopped.");
	if (error instanceof Anthropic.APIConnectionTimeoutError)
		return new ProviderError("timeout", "The provider took too long to answer.");
	if (error instanceof Anthropic.APIConnectionError)
		return new ProviderError("unreachable", "Can't reach the provider.");
	if (!(error instanceof Anthropic.APIError))
		return new ProviderError("unknown", error instanceof Error ? error.message : String(error));
	const { status, type } = error;
	const said = error.apiMessage ?? `The provider answered with status ${status ?? "unknown"}.`;
	if (status === 401 || type === "authentication_error")
		return new ProviderError("auth", "The provider doesn't accept this key.");
	if (status === 403 || type === "permission_error") return new ProviderError("auth", said);
	// Out of credit counts as a limit: this account can't answer now, another provider can.
	if (status === 429 || type === "rate_limit_error" || status === 402 || type === "billing_error")
		return new ProviderError("rate_limit", said, retryAt(error));
	if (status === 529 || status === 503 || type === "overloaded_error")
		return new ProviderError("overloaded", "The provider is overloaded right now.", retryAt(error));
	if (status === 504 || status === 408 || type === "timeout_error")
		return new ProviderError("timeout", "The provider took too long to answer.");
	if (status === 413) return new ProviderError("too_long", said);
	if (status === 404 || type === "not_found_error")
		return new ProviderError("unknown", `The provider doesn't have this model for you: ${said}`);
	// A spend limit the person set themselves has no code of its own; the docs give only this opening.
	if (said.startsWith("You have reached your specified")) return new ProviderError("rate_limit", said);
	if ((status && status < 500) || type === "invalid_request_error")
		return new ProviderError("bad_request", said);
	return new ProviderError("unknown", said);
}

/** "Too long" is a plain 400 that says so only in words. Counting is free, so count. */
async function tooLong(client: Anthropic, body: Body, signal: AbortSignal): Promise<boolean> {
	if (JSON.stringify(body.messages).length + JSON.stringify(body.system ?? "").length < 150_000) return false;
	try {
		const { model, messages, system, tools } = body;
		const [count, about] = await Promise.all([
			client.beta.messages.countTokens(
				{ model, messages, system, tools, betas: body.betas?.filter((beta) => beta === fallbackBeta) },
				{ signal },
			),
			client.models.retrieve(model, {}, { signal }),
		]);
		return !!about.max_input_tokens && count.input_tokens > about.max_input_tokens;
	} catch {
		return false;
	}
}

type Counted = Pick<
	Anthropic.Beta.BetaUsage,
	| "input_tokens"
	| "output_tokens"
	| "cache_read_input_tokens"
	| "cache_creation_input_tokens"
	| "cache_creation"
> &
	Partial<Pick<Anthropic.Beta.BetaUsage, "speed" | "inference_geo" | "server_tool_use">>;

const amount = (value: unknown) =>
	typeof value === "number" && value > 0 && Number.isFinite(value) ? Math.round(value) : 0;
/**
 * Counts, and what changes their price: https://platform.claude.com/docs/en/about-claude/pricing
 * Also reads what Claude Code wrote in its logs, so nothing in it is taken for granted.
 */
export function anthropicUsage(usage: { [field in keyof Counted]?: unknown }): Usage {
	const under = (field: "cache_creation" | "server_tool_use", name: string) =>
		amount((usage[field] as Record<string, unknown> | null | undefined)?.[name]);
	const hour = under("cache_creation", "ephemeral_1h_input_tokens");
	const cacheWrite = Math.max(amount(usage.cache_creation_input_tokens), hour);
	const searches = under("server_tool_use", "web_search_requests");
	const times = (usage.speed === "fast" ? 2 : 1) * (usage.inference_geo === "us" ? 1.1 : 1);
	return {
		input: amount(usage.input_tokens),
		output: amount(usage.output_tokens),
		cacheRead: amount(usage.cache_read_input_tokens),
		cacheWrite,
		...(hour ? { longWrite: { tokens: hour, times: 2 } } : {}),
		...(times === 1 ? {} : { times }),
		...(searches ? { fees: searches * 0.01 } : {}),
	};
}

/** Declined before writing anything, these kinds cost nothing, although their tokens are reported. */
const freeKinds = new Set<string | null>(["cyber", "cryptanalysis", "general_harms", null]);
const charged = (usage: Counted, declined: string | null | undefined): Usage =>
	declined !== undefined && !usage.output_tokens && freeKinds.has(declined)
		? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
		: anthropicUsage(usage);

const declineOf = (answer: Beta) =>
	answer.stop_details?.type === "refusal" ? answer.stop_details : undefined;

/** Who ran, in order, and what each is charged for. The last one gave the answer. */
function billedOf(answer: Beta, asked: string): Billed[] {
	const refused = answer.stop_reason === "refusal" ? (declineOf(answer)?.category ?? null) : undefined;
	const ran = (answer.usage.iterations ?? []).filter(
		(one) => one.type === "message" || one.type === "fallback_message",
	);
	// These hold for all of it, and only the sum of it says them.
	const { speed, inference_geo } = answer.usage;
	// Charged for, but not in the sum: https://platform.claude.com/docs/en/build-with-claude/compaction
	const beside = (answer.usage.iterations ?? []).flatMap((one): Billed[] =>
		one.type === "compaction" || one.type === "advisor_message"
			? [
					{
						name: one.type === "advisor_message" ? one.model : asked,
						usage: anthropicUsage({ ...one, speed, inference_geo }),
						beside: true,
					},
				]
			: [],
	);
	if (!ran.some((one) => one.type === "fallback_message"))
		return [...beside, { name: asked, usage: charged(answer.usage, refused) }];
	const handed = answer.content.filter((block) => block.type === "fallback");
	const hops = ran.map((one, index) => {
		const last = index === ran.length - 1;
		return {
			name: one.type === "message" ? asked : one.model,
			usage: charged(
				// Searches are counted once for the whole request.
				{ ...one, speed, inference_geo, ...(last ? { server_tool_use: answer.usage.server_tool_use } : {}) },
				last ? refused : (handed[index]?.trigger?.category ?? null),
			),
		};
	});
	return [...beside, ...hops];
}

const stops: Record<string, Stop> = {
	end_turn: "end",
	stop_sequence: "end",
	tool_use: "tool",
	refusal: "refusal",
	// Cut short, one way or another. Sending the history back goes on from there.
	max_tokens: "length",
	model_context_window_exceeded: "length",
	pause_turn: "length",
	server_timeout: "length",
};

/** The answer as history: exactly what the API wants back on the next turn. */
function toMessage(answer: Beta, stop: Stop, target: Target): Message {
	// A declined answer is not kept, not even its beginning.
	if (stop === "refusal") return { role: "assistant", content: [] };
	const handover = answer.content.findLastIndex((block) => block.type === "fallback");
	const content = answer.content.flatMap((block, index): Part[] => {
		switch (block.type) {
			case "text":
				return block.text ? [{ type: "text", text: block.text }] : [];
			case "tool_use":
				// Cut off, or written by a model that was then stopped: it must not run.
				return stop === "tool" && index > handover
					? [{ type: "tool_call", id: block.id, name: block.name, args: block.input }]
					: [];
			case "thinking":
			case "redacted_thinking":
				if (index < handover) return [];
				break;
			case "fallback":
				break;
			default:
				return [];
		}
		return [
			{
				type: "thinking",
				text: block.type === "thinking" ? block.thinking : "",
				// The model asked for, even when another took over: the API sorts out whose thinking it is.
				opaque: { provider: target.provider, model: target.name, block },
			},
		];
	});
	// An assistant turn can't end in thinking.
	while (content.at(-1)?.type === "thinking") content.pop();
	return { role: "assistant", content };
}

/** The body as it came, but for the model's name, and for thinking that the hub wrote itself, which has no real signature. */
function rawBody(target: Target, { body }: Raw): Record<string, unknown> {
	const ours = (block: unknown) => {
		const { type, signature } = (block ?? {}) as { type?: unknown; signature?: unknown };
		return type === "thinking" && typeof signature === "string" && signature.startsWith(hubMark);
	};
	const messages = Array.isArray(body.messages)
		? body.messages.flatMap((message) => {
				if (!Array.isArray(message?.content) || !message.content.some(ours)) return [message];
				const content = message.content.filter((block: unknown) => !ours(block));
				return content.length ? [{ ...message, content }] : [];
			})
		: body.messages;
	return { ...body, model: target.name, messages };
}

/** What a refusal in the provider's own words has to say for itself. */
function withRaw(problem: ProviderError, status: number, body: unknown, headers?: Headers) {
	const kept = ["retry-after", "x-should-retry", "request-id"].flatMap((name) => {
		const value = headers?.get(name);
		return value ? [[name, value]] : [];
	});
	problem.raw = { status, body: JSON.stringify(body), headers: Object.fromEntries(kept) };
	return problem;
}

const wroteIn = (told: { type: string; delta?: unknown }) => {
	if (told.type !== "content_block_delta") return 0;
	const { text, thinking, partial_json } = told.delta as Record<string, unknown>;
	const piece = text ?? thinking ?? partial_json;
	return typeof piece === "string" ? piece.length : 0;
};

/** Passes a request and its answer on untouched, and only reads along to know what it cost. */
async function* passOn(target: Target, { signal }: Call, raw: Raw): AsyncGenerator<AdapterEvent> {
	const client = clientFor(target);
	let answer: Beta | undefined;
	try {
		const response = await client
			.post("/v1/messages?beta=true", { body: rawBody(target, raw), headers: raw.headers, signal })
			.asResponse();
		const limits = limitsOf(response.headers);
		if (limits.length) yield { type: "limits", limits };
		if (response.headers.get("content-type")?.includes("json")) {
			const data = await response.text();
			answer = JSON.parse(data) as Beta;
			yield { type: "raw", data, id: answer.id };
		} else
			for await (const { event, data } of Stream.rawEvents(response)) {
				const told = JSON.parse(data) as
					| Anthropic.Beta.BetaRawMessageStreamEvent
					| { type: "ping" }
					| { type: "error"; error: { type: string; message: string } };
				if (told.type === "error") {
					const { type, message } = told.error;
					const code = type === "overloaded_error" || type === "rate_limit_error" ? type : null;
					throw withRaw(
						new ProviderError(
							code === "overloaded_error" ? "overloaded" : code ? "rate_limit" : "unknown",
							message,
						),
						code === "overloaded_error" ? 529 : code ? 429 : 500,
						told,
					);
				}
				if (told.type === "message_start") answer = { ...told.message, content: [] };
				else if (told.type === "content_block_start") answer?.content.push(told.content_block);
				else if (told.type === "message_delta" && answer) {
					answer.stop_reason = told.delta.stop_reason;
					answer.stop_details = told.delta.stop_details;
					const counted = Object.entries(told.usage).filter(([, value]) => value !== null);
					answer.usage = { ...answer.usage, ...Object.fromEntries(counted) };
				}
				const id = told.type === "message_start" ? { id: told.message.id } : {};
				yield { type: "raw", event, data, wrote: wroteIn(told), ...id };
			}
		signal.throwIfAborted();
		if (!answer?.stop_reason)
			throw new ProviderError("unknown", "The provider hung up before the answer was finished.");
		const billed = billedOf(answer, target.name);
		yield {
			type: "done",
			stop: stops[answer.stop_reason] ?? "end",
			message: { role: "assistant", content: [] },
			usage: billed.at(-1)!.usage,
			billed,
		};
	} catch (error) {
		const refused = error instanceof Anthropic.APIError && error.status && error.headers ? error : undefined;
		if (refused) {
			const limits = limitsOf(refused.headers!);
			if (limits.length) yield { type: "limits", limits };
		}
		const problem = signal.aborted ? new ProviderError("stopped", "Stopped.") : toProblem(error);
		if (refused?.error) withRaw(problem, refused.status!, refused.error, refused.headers);
		if (answer) problem.billed = [{ name: target.name, usage: anthropicUsage(answer.usage) }];
		throw problem;
	}
}

async function count(target: Target, raw: Raw, signal: AbortSignal): Promise<number> {
	try {
		const counted = await clientFor(target).post<{ input_tokens: number }>(
			"/v1/messages/count_tokens?beta=true",
			{ body: rawBody(target, raw), headers: raw.headers, signal },
		);
		return counted.input_tokens;
	} catch (error) {
		const problem = toProblem(error);
		if (error instanceof Anthropic.APIError && error.status && error.error)
			withRaw(problem, error.status, error.error, error.headers);
		throw problem;
	}
}

async function* stream(target: Target, call: Call, official: boolean): AsyncGenerator<AdapterEvent> {
	const client = clientFor(target);
	const body = toBody(target, call, official);
	const { signal } = call;
	const running = client.beta.messages.stream(body, { signal });
	// The loop below reports failures. Without this, one that nobody awaits would end the process.
	running.done().catch(() => {});
	let thought = false;
	try {
		const { response } = await running.withResponse();
		const limits = limitsOf(response.headers);
		if (limits.length) yield { type: "limits", limits };
		for await (const event of running) {
			if (event.type === "content_block_start" && event.content_block.type === "thinking" && thought) {
				yield { type: "thinking", text: "\n\n" };
				thought = false;
			}
			if (event.type !== "content_block_delta") continue;
			if (event.delta.type === "thinking_delta" && event.delta.thinking) {
				thought = true;
				yield { type: "thinking", text: event.delta.thinking };
			}
			// Half of a JSON answer is no use, and holding it leaves room for another model if this one fails.
			if (event.delta.type === "text_delta" && event.delta.text && !call.format)
				yield { type: "text", text: event.delta.text };
		}
		signal.throwIfAborted();
		const answer = await running.finalMessage();
		const billed = billedOf(answer, target.name);
		if (answer.stop_reason === "schema_enforcement_failed")
			throw new ProviderError("unknown", "The answer never matched the schema.", undefined, billed);
		const stop = stops[answer.stop_reason ?? ""] ?? "end";
		const message = toMessage(answer, stop, target);
		if (call.format) {
			const text = message.content.findLast((part) => part.type === "text");
			if (text) yield { type: "text", text: text.text };
		}
		for (const part of message.content) if (part.type === "tool_call") yield part;
		const note =
			stop === "refusal"
				? (declineOf(answer)?.explanation ?? "The provider's safety check declined this request.")
				: undefined;
		yield { type: "done", stop, message, usage: billed.at(-1)!.usage, billed, ...(note ? { note } : {}) };
	} catch (error) {
		if (error instanceof Anthropic.APIError && error.headers) {
			const limits = limitsOf(error.headers);
			if (limits.length) yield { type: "limits", limits };
		}
		let problem = signal.aborted ? new ProviderError("stopped", "Stopped.") : toProblem(error);
		if (problem.code === "bad_request" && official && (await tooLong(client, body, signal)))
			problem = new ProviderError("too_long", "This is longer than the model can read at once.");
		// What was read and written until then is charged all the same.
		const begun = running.currentMessage;
		if (!problem.billed && begun)
			problem.billed = [{ name: target.name, usage: anthropicUsage(begun.usage) }];
		throw problem;
	} finally {
		running.abort();
	}
}

async function list(target: Omit<Target, "name">, signal: AbortSignal) {
	const client = clientFor(target);
	const found = [];
	try {
		for await (const model of client.models.list({ limit: 1000 }, { signal })) {
			if (model.lifecycle === "retired") continue;
			found.push({
				name: model.id,
				label: model.display_name,
				context: model.max_input_tokens ?? undefined,
				maxOutput: model.max_tokens ?? undefined,
				images: model.capabilities?.image_input?.supported,
				tools: true,
				thinking: model.capabilities?.thinking?.supported,
			});
		}
	} catch (error) {
		throw signal.aborted ? new ProviderError("stopped", "Stopped.") : toProblem(error);
	}
	return found;
}

/**
 * Other companies speak this protocol too, but not its beta features, so those go to Anthropic's own address only.
 * Tests pass their own `official` to play Anthropic on this machine.
 */
export const anthropicAdapter = (
	official = (baseUrl: string) => new URL(baseUrl).hostname === "api.anthropic.com",
): Adapter => ({
	stream: (target, call) =>
		call.raw ? passOn(target, call, call.raw) : stream(target, call, official(target.baseUrl)),
	list,
	takes: (_target, raw) => raw.protocol === "anthropic" && raw.path === "/messages",
	count,
});

export const anthropic = anthropicAdapter();
