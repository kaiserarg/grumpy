// What both OpenAI protocols share: tool calls and options, which models and servers get wrong in their own ways.
import type { Message, Usage } from "../../shared/llm.ts";
import { type Dialect, parse } from "./wire.ts";

type Body = Record<string, unknown>;

/** An object, or the model's own text when that isn't readable, so that whoever runs the tool can tell it. */
export function readArgs(text: string): unknown {
	if (!text.trim()) return {};
	let value = parse(text);
	// Some models put the JSON in a string.
	if (typeof value === "string") value = parse(value);
	return value && typeof value === "object" && !Array.isArray(value) ? value : text;
}

/** Always valid JSON: llama.cpp refuses a whole conversation over one bad call in it. */
export const writeArgs = (args: unknown) =>
	JSON.stringify(typeof args === "string" ? { unreadable: args } : (args ?? {}));

/** Strict schemas must close every object and require every field. Others are sent as a wish. */
export function strict(schema: unknown): boolean {
	if (!schema || typeof schema !== "object") return true;
	if (Array.isArray(schema)) return schema.every(strict);
	const one = schema as Body;
	if (one.properties && typeof one.properties === "object") {
		const required = Array.isArray(one.required) ? one.required : [];
		if (one.additionalProperties !== false) return false;
		if (Object.keys(one.properties).some((name) => !required.includes(name))) return false;
		return Object.values(one.properties).every(strict) && strict(one.$defs) && strict(one.anyOf);
	}
	if (one.type === "object") return false;
	return Object.values(one).every(strict);
}

const steps = ["max", "xhigh", "high", "medium", "low"];

/** The same request with the option it was refused for made milder or left out. Null when it was something else. */
export function soften(body: Body, complaint: string): Body | null {
	const next = { ...body };
	const reasoning = { ...(body.reasoning as Body | undefined) };
	const effort = (body.reasoning_effort ?? reasoning.effort) as string | undefined;
	if (reasoning.summary && /summary/i.test(complaint)) delete reasoning.summary;
	else if (effort && /effort|thinking|reasoning/i.test(complaint)) {
		const known =
			!/not supported with this model|unsupported_parameter|unknown|unrecognized|does not support (thinking|reasoning)/i.test(
				complaint,
			);
		const at = steps.indexOf(effort);
		// One step down, and no further than high: below that, the model's own setting is the better guess.
		const lower = known && at >= 0 && at < 2 ? steps[at + 1] : undefined;
		if ("reasoning_effort" in body) next.reasoning_effort = lower;
		else reasoning.effort = lower;
	} else if (reasoning.summary && /reasoning/i.test(complaint)) delete reasoning.summary;
	else if (body.max_tokens && /max_completion_tokens/.test(complaint)) {
		next.max_completion_tokens = body.max_tokens;
		delete next.max_tokens;
	} else if (body.stream_options && /stream_options|include_usage/.test(complaint))
		delete next.stream_options;
	else return null;
	if (body.reasoning) next.reasoning = Object.values(reasoning).some(Boolean) ? reasoning : undefined;
	return next;
}

/** For servers that don't count. About four characters to a token. */
export function guessUsage(messages: Message[], answer: Message): Usage {
	const size = (list: Message[]) =>
		list
			.flatMap((message) => message.content)
			.reduce((sum, part) => {
				if (part.type === "text" || part.type === "thinking") return sum + part.text.length;
				if (part.type === "tool_result") return sum + part.content.length;
				if (part.type === "tool_call") return sum + part.name.length + writeArgs(part.args).length;
				return sum + 4000;
			}, 0);
	return {
		input: Math.ceil(size(messages) / 4),
		output: Math.ceil(size([answer]) / 4),
		cacheRead: 0,
		cacheWrite: 0,
	};
}

/** What is known beside the usage itself, and changes what it costs. */
export type Billing = { dialect: Dialect; model: string; tier?: string | null };

/** OpenAI's service tiers, against its standard prices: https://developers.openai.com/api/docs/pricing */
function tierTimes({ dialect, model, tier }: Billing): number | undefined {
	if (dialect !== "openai") return;
	if (tier === "flex") return 0.5;
	if (tier === "priority" || tier === "fast") {
		if (/^gpt-5\.5/.test(model)) return 2.5;
		if (/^gpt-4\.1/.test(model)) return 1.75;
		return /^gpt-4o-mini/.test(model) ? 5 / 3 : /^gpt-4o/.test(model) ? 1.7 : 2;
	}
	// 3 for these two is a promotion until the end of February 2027. Too high is the safer mistake.
	if (tier === "ultrafast") return /^gpt-6\.2-/.test(model) && Date.now() < Date.UTC(2027, 2, 1, 8) ? 3 : 6;
}

export type ChatUsage = {
	prompt_tokens?: number;
	completion_tokens?: number;
	total_tokens?: number;
	prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
	prompt_cache_hit_tokens?: number;
	/** OpenRouter: dollars taken from the account. With the person's own key there, `cost` is only the fee. */
	cost?: number;
	is_byok?: boolean;
	cost_details?: { upstream_inference_cost?: number | null } | null;
};
export function chatUsage(usage: ChatUsage, about: Billing): Usage {
	const input = usage.prompt_tokens ?? 0;
	const cacheRead = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
	const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
	return {
		input: Math.max(0, input - cacheRead - cacheWrite),
		// Where thinking isn't in the completion count, only the total has it, and it is paid for.
		output: Math.max(usage.completion_tokens ?? 0, (usage.total_tokens ?? 0) - input),
		cacheRead,
		cacheWrite,
		times: tierTimes(about),
		...(about.dialect === "openrouter" && typeof usage.cost === "number" && usage.cost >= 0
			? { charged: usage.cost + (usage.is_byok ? (usage.cost_details?.upstream_inference_cost ?? 0) : 0) }
			: {}),
	};
}

export type ResponsesUsage = {
	input_tokens?: number;
	output_tokens?: number;
	input_tokens_details?: {
		cached_tokens?: number;
		cache_write_tokens?: number;
		cache_write_tokens_details?: { ttl_12h_tokens?: number } | null;
	};
};
/** The whole answer: its tier and its web searches are charged for beside the tokens. */
export type Answered = {
	usage?: ResponsesUsage | null;
	service_tier?: string | null;
	output?: { type?: string; action?: { type?: string } }[] | null;
};
export function responsesUsage(
	usage: ResponsesUsage,
	{ service_tier: tier, output }: Answered,
	model: string,
): Usage {
	const cacheRead = usage.input_tokens_details?.cached_tokens ?? 0;
	const cacheWrite = usage.input_tokens_details?.cache_write_tokens ?? 0;
	const long = usage.input_tokens_details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
	const searches = Array.isArray(output)
		? output.filter((item) => item?.type === "web_search_call" && item.action?.type === "search").length
		: 0;
	return {
		input: Math.max(0, (usage.input_tokens ?? 0) - cacheRead - cacheWrite),
		output: usage.output_tokens ?? 0,
		cacheRead,
		cacheWrite,
		times: tierTimes({ dialect: "openai", model, tier }),
		...(long ? { longWrite: { tokens: Math.min(long, cacheWrite), times: 2.5 } } : {}),
		...(searches ? { fees: searches * 0.01 } : {}),
	};
}
