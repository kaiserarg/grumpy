// The one shape for talking to a language model. Adapters translate to and from it; nothing else knows a provider's format.
import { z } from "zod";

export const Part = z.discriminatedUnion("type", [
	z.object({ type: z.literal("text"), text: z.string() }),
	z.object({ type: z.literal("image"), mime: z.string(), data: z.string().describe("base64") }),
	z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), args: z.unknown() }),
	z.object({
		type: z.literal("tool_result"),
		callId: z.string(),
		content: z.string(),
		isError: z.boolean().optional(),
	}),
	// `opaque` is the provider's own block. It must go back unchanged, to the same model only, in the same place.
	z.object({
		type: z.literal("thinking"),
		text: z.string(),
		opaque: z.object({ provider: z.string(), model: z.string(), block: z.unknown() }).optional(),
	}),
]);
export type Part = z.infer<typeof Part>;

export const Message = z.object({
	role: z.enum(["system", "user", "assistant", "tool"]),
	content: z.array(Part),
});
export type Message = z.infer<typeof Message>;

export const Tool = z.object({
	name: z.string(),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()).describe("JSON Schema of the arguments"),
});
export type Tool = z.infer<typeof Tool>;

export const Kind = z.enum(["quick", "writing", "code", "hard", "long", "extract", "agent"]);
export type Kind = z.infer<typeof Kind>;
export const kindNames: Record<Kind, string> = {
	quick: "Quick question",
	writing: "Writing",
	code: "Code",
	hard: "Hard reasoning",
	long: "Long reading",
	extract: "Extraction",
	agent: "Agent step",
};

export const Mode = z.enum(["auto", "best", "thrifty", "local", "off"]);
export type Mode = z.infer<typeof Mode>;
export const modeNames: Record<Mode, string> = {
	auto: "Auto",
	best: "Best",
	thrifty: "Thrifty",
	local: "Local only",
	off: "Off",
};

export const Effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof Effort>;

/** Who asked. Shows in the ledger, and quotas can apply to it. */
export type Who = { type: "chat" | "app" | "task" | "system"; id: string; project?: string };

/**
 * A request as another program sent it, in a provider's own format. Sent on as it is when the model it names speaks
 * that format, because re-shaping would lose what we don't know about, such as thinking blocks and cache marks.
 */
export type Raw = {
	protocol: "anthropic" | "openai";
	path: "/messages" | "/chat/completions" | "/responses";
	body: Record<string, unknown>;
	/** Set when `messages` and the rest can't say all of it: why not, for a person to read. */
	cant?: string;
	/** Headers that belong to the format, such as anthropic-beta. Never a key. */
	headers: Record<string, string>;
};

export type RunRequest = {
	/** "auto", or a model's id. */
	model: string;
	/** Models tried and turned down already, for "try again with another model" and for moving up a tier. */
	avoid?: string[];
	/** The smallest tier that will do, after something smaller failed. If nothing reaches it, the highest there is. */
	floor?: number;
	/** True: if the model asked for by name can't take this, another may. Never past `private` or the mode Off. */
	fallback?: boolean;
	messages: Message[];
	tools?: Tool[];
	/** JSON Schema the answer must match. */
	format?: { name: string; schema: Record<string, unknown> };
	maxOutput?: number;
	effort?: Effort;
	/** Defaults to the hub's current mode. */
	mode?: Mode;
	/** True: this must never leave the machine. */
	private?: boolean;
	kind?: Kind;
	/**
	 * A conversation or an agent's run. Requests with the same thread prefer the same model, for its prompt cache,
	 * and what comes of the run is credited to the models that worked on it.
	 */
	thread?: string;
	who: Who;
	/** The id the answer gets, when the app that asked is told one. A `raw` answer brings its own. */
	answer?: string;
	/** `messages` and the rest still say the same, for the choice, the limits and other models. */
	raw?: Raw;
	signal?: AbortSignal;
};

export type Usage = {
	/** Input tokens not read from or written to a cache. */
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** The part of `cacheWrite` that is kept for hours, and how many times the input price it costs. */
	longWrite?: { tokens: number; times: number };
	/** Times the model's list price: a faster tier, or a place it has to run. */
	times?: number;
	/** Dollars beside the tokens, such as for web searches. */
	fees?: number;
	/** Dollars the provider says it charged. Counts instead of our own sum. */
	charged?: number;
};

export type Stop = "end" | "length" | "tool" | "refusal" | "stopped";

export type Considered = {
	model: string;
	score: number;
	/** Set when the model can't take this request. One short sentence a person can act on. */
	out?: string;
	/** What the score is made of, each from 0 to 1. */
	parts?: { quality: number; cost: number; speed: number; quota: number; sticky: number };
};

export type Decision = {
	id: string;
	kind: Kind;
	/** One sentence on why it was taken for that kind. Not there when whoever asked said the kind. */
	because?: string;
	mode: Mode;
	chosen: string;
	/** One plain sentence: "Best at code for you, and 62% of this week's quota is left." */
	why: string;
	/** Best first, then the ones that couldn't. Leaves out models that are turned off, and after 40 the rest. */
	considered: Considered[];
};

export type RunEvent =
	| { type: "routed"; decision: Decision }
	/** The model before failed, before it wrote anything, and another takes over. */
	| { type: "switched"; from: string; to: string; why: string }
	/** Keys or passwords were found in what goes to a cloud model. `kept`: they were replaced, and didn't leave. */
	| { type: "secrets"; count: number; kinds: string[]; kept: boolean }
	/** A model on this machine is being started first. `why` is a sentence to show until something else comes. */
	| { type: "waiting"; model: string; why: string }
	| { type: "text"; text: string }
	| { type: "thinking"; text: string }
	| { type: "tool_call"; id: string; name: string; args: unknown }
	/**
	 * Instead of text, thinking and tool calls, when `raw` was sent on: the provider's own events, one by one,
	 * or its whole answer as one. The `done` after them has an empty message.
	 */
	| { type: "raw"; event?: string | null; data: string }
	/** Last event of a run that worked. `message` is what to append to the history, unchanged. */
	| {
			type: "done";
			stop: Stop;
			message: Message;
			usage: Usage;
			cost: number;
			/** Its price isn't known, or not all of it, so `cost` is too low. */
			unpriced: boolean;
			/** The model that answered. Not always the one chosen: a provider may hand a declined request to another. */
			model: string;
			ledger: number;
			/** For the person: why it was declined, or that another model took over. */
			note?: string;
	  }
	/** Last event of a run that didn't. */
	| {
			type: "error";
			code: ErrorCode;
			message: string;
			retryAt?: string;
			/** The provider's own refusal of a `raw` request. */
			raw?: RawError;
	  };
export type RawError = { status: number; body: string; headers: Record<string, string> };

export type ErrorCode =
	| "no_model" // nothing can take this request
	| "quota" // a hard quota is used up
	| "auth"
	| "rate_limit"
	| "overloaded"
	| "too_long"
	| "bad_request"
	| "unreachable"
	| "timeout"
	| "stopped"
	| "unknown";
