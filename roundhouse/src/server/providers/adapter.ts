import type { Effort, ErrorCode, Message, Raw, RawError, Stop, Tool, Usage } from "../../shared/llm.ts";

/** Where a call goes. `name` is what the provider calls the model. */
export type Target = {
	provider: string;
	/** What people call the provider, for error messages. */
	called?: string;
	baseUrl: string;
	key: string | null;
	name: string;
	local: boolean;
	/** The most it can write in one answer, when known. */
	maxOutput?: number | null;
};

export type Call = {
	messages: Message[];
	tools?: Tool[];
	format?: { name: string; schema: Record<string, unknown> };
	maxOutput?: number;
	effort?: Effort;
	/** Set when more requests that start the same will follow, so a prompt cache pays off. */
	thread?: string;
	/** Send this on instead, and answer with `raw` events. Only given when `takes` said yes. */
	raw?: Raw;
	signal: AbortSignal;
};

/** What a provider says is left, from its response headers. */
export type Limit = {
	unit: "tokens" | "requests";
	amount: number;
	left: number;
	reset: string;
	span: "minute" | "5h" | "day" | "week" | "month";
};

/** One model's part of a call, by the name the provider gives that model. */
export type Billed = {
	name: string;
	usage: Usage;
	/** It helped with the answer, such as by summing up the history. Otherwise it declined, or gave the answer. */
	beside?: boolean;
};

export type AdapterEvent =
	| { type: "text"; text: string }
	| { type: "thinking"; text: string }
	| { type: "tool_call"; id: string; name: string; args: unknown }
	/** `wrote`: how many characters of the answer are in it, as far as they can be seen. `id`: the answer's, once. */
	| { type: "raw"; event?: string | null; data: string; wrote?: number; id?: string }
	| { type: "limits"; limits: Limit[] }
	/** Exactly one, last. Failures are thrown as ProviderError instead. */
	| {
			type: "done";
			stop: Stop;
			message: Message;
			usage: Usage;
			/**
			 * Every model that ran, when the provider itself may hand a request over to another one.
			 * In order: the last gave the answer, and `usage` is its share. Left out: only the model asked for ran.
			 */
			billed?: Billed[];
			/** Why it stopped, for a person to read. Set for a refusal. */
			note?: string;
	  };

/** What a provider lists about a model. Fields it doesn't say are left out, and the catalog fills them in. */
export type Listed = {
	name: string;
	label?: string;
	context?: number;
	maxOutput?: number;
	images?: boolean;
	tools?: boolean;
	thinking?: boolean;
};

export type Adapter = {
	stream(target: Target, call: Call): AsyncIterable<AdapterEvent>;
	list(target: Omit<Target, "name">, signal: AbortSignal): Promise<Listed[]>;
	/** Whether this request can go to this provider as it is. */
	takes?(target: Target, raw: Raw): boolean;
	/** The provider's own count of a raw request's input tokens. Free. */
	count?(target: Target, raw: Raw, signal: AbortSignal): Promise<number>;
};

/** On thinking and items that the hub wrote for another program. No provider knows them, so they never go to one. */
export const hubMark = "roundhouse";

export class ProviderError extends Error {
	code: ErrorCode;
	/** What the provider answered, when the request was sent on as it was. */
	raw?: RawError;
	/** When it is worth trying this provider again. */
	retryAt?: Date;
	/** What it cost although it failed. */
	billed?: Billed[];
	constructor(code: ErrorCode, message: string, retryAt?: Date, billed?: Billed[]) {
		super(message);
		this.name = "ProviderError";
		this.code = code;
		this.retryAt = retryAt;
		this.billed = billed;
	}
}
