import type { Effort, ErrorCode, Message, Stop, Tool, Usage } from "../../shared/llm.ts";

/** Where a call goes. `name` is what the provider calls the model. */
export type Target = { provider: string; baseUrl: string; key: string | null; name: string; local: boolean };

export type Call = {
	messages: Message[];
	tools?: Tool[];
	format?: { name: string; schema: Record<string, unknown> };
	maxOutput?: number;
	effort?: Effort;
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

export type AdapterEvent =
	| { type: "text"; text: string }
	| { type: "thinking"; text: string }
	| { type: "tool_call"; id: string; name: string; args: unknown }
	| { type: "limits"; limits: Limit[] }
	/** Exactly one, last. Failures are thrown as ProviderError instead. */
	| { type: "done"; stop: Stop; message: Message; usage: Usage };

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
};

export class ProviderError extends Error {
	code: ErrorCode;
	/** When it is worth trying this provider again. */
	retryAt?: Date;
	constructor(code: ErrorCode, message: string, retryAt?: Date) {
		super(message);
		this.name = "ProviderError";
		this.code = code;
		this.retryAt = retryAt;
	}
}
