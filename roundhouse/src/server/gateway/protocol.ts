// What the three ways of asking have in common. Each has its own file: anthropic.ts, chat.ts, responses.ts.
import type { ErrorCode, Message, Part, Raw, RunEvent, RunRequest, Tool } from "../../shared/llm.ts";

export type Json = Record<string, unknown>;
export type Call = Extract<Part, { type: "tool_call" }>;
export type Done = Extract<RunEvent, { type: "done" }>;

export type Trouble = {
	code: ErrorCode | "no_key" | "not_found" | "too_large";
	message: string;
	retryAt?: string;
};
/** A request turned down before it reaches a model. */
export class Refused extends Error {
	trouble: Trouble;
	constructor(code: Trouble["code"], message: string) {
		super(message);
		this.trouble = { code, message };
	}
}

/** A request, read into the hub's own shape. */
export type Asked = {
	/** As the program wrote it: "auto", "auto:thrifty", an id or a bare name. */
	model: string;
	request: Pick<RunRequest, "messages" | "tools" | "format" | "maxOutput" | "effort">;
	stream: boolean;
	/** Ties the requests of one conversation together, when the program says so. */
	thread?: string;
	/** Asked for, but lost in translation. Said in a header, because the answer is still worth having. */
	ignored: Set<string>;
	/** Lost in translation too, but without it the answer would be wrong. Only a pass-through can take this request. */
	cant?: string;
};

/** Writes an answer the way a protocol wants it. Every method but `whole` gives back server-sent events. */
export type Writer = {
	start(): string;
	text(text: string): string;
	thinking(text: string): string;
	call(call: Call): string;
	end(done: Done): string;
	fail(trouble: Trouble): string;
	/** The answer in one piece, for a program that doesn't stream. */
	whole(done: Done): Json;
};
export type About = { model: string; at: Date; id: string; input: number };

export type Protocol = {
	speaks: Raw["protocol"];
	path: Raw["path"];
	/** Request headers that belong to the format, and go along when a request is passed on. */
	headers: string[];
	/** Says "still here" to a program that would give up on a silent connection. */
	ping: string;
	read(body: Json, headers: Headers): Asked;
	write(body: Json, about: About): Writer;
	refuse(trouble: Trouble): Json;
};

export const statusOf: Record<Trouble["code"], number> = {
	no_key: 401,
	// Not 401: the program's own key is fine, it is the hub's key for the provider that isn't.
	auth: 403,
	not_found: 404,
	no_model: 400,
	bad_request: 400,
	too_long: 400,
	too_large: 413,
	quota: 429,
	rate_limit: 429,
	overloaded: 529,
	timeout: 504,
	unreachable: 502,
	unknown: 502,
	stopped: 499,
};

export const event = (name: string | null | undefined, data: string | object) =>
	`${name ? `event: ${name}\n` : ""}${(typeof data === "string" ? data : JSON.stringify(data))
		.split("\n")
		.map((line) => `data: ${line}\n`)
		.join("")}\n`;

// Requests come from any program, so nothing about their shape is certain.
export const isJson = (value: unknown): value is Json =>
	!!value && typeof value === "object" && !Array.isArray(value);
export const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const number = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;

export const say = (words: string): Part => ({ type: "text", text: words });
export const line = (role: Message["role"], content: Part[]): Message[] =>
	content.length ? [{ role, content }] : [];

/** A picture in the request itself. One behind an address isn't fetched: the hub doesn't open links for a stranger. */
export function imageFrom(url: string): Part | undefined {
	const [, mime, data] = /^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/s.exec(url) ?? [];
	return mime && data ? { type: "image", mime, data } : undefined;
}

/** Arguments that aren't a JSON object stay as the text they were, as the adapters do it. */
export function argsFrom(json: string): unknown {
	if (!json.trim()) return {};
	try {
		const value = JSON.parse(json);
		return isJson(value) ? value : json;
	} catch {
		return json;
	}
}
export const argsOf = (args: unknown) => (isJson(args) ? args : { unreadable: args });

/**
 * "You must call this tool" has no place in the hub's own shape, and several models refuse it. Saying it in words,
 * and offering only that tool, gets the same answer nearly always.
 */
export function insist(asked: Asked["request"], choice: "none" | "any" | { name: string } | undefined) {
	if (!choice || !asked.tools?.length) return;
	if (choice === "none") {
		asked.tools = undefined;
		return;
	}
	let words = "Answer by calling one of the tools.";
	if (typeof choice === "object") {
		const only = asked.tools.filter((tool) => tool.name === choice.name);
		if (!only.length)
			throw new Refused("bad_request", `tool_choice names "${choice.name}", which isn't one of the tools.`);
		asked.tools = only;
		words = `Answer by calling the tool "${choice.name}".`;
	}
	asked.messages.push({ role: "system", content: [say(words)] });
}

export function effortFrom(value: unknown): RunRequest["effort"] {
	if (value === "minimal") return "low";
	return ["low", "medium", "high", "xhigh", "max"].find((level) => level === value) as RunRequest["effort"];
}

/** Tools that run at a provider mean nothing to the others. Among other tools they are left out; alone, they are the point. */
export function hosted(asked: Asked, names: string[], tools: Tool[]) {
	if (!names.length) return;
	for (const name of names) asked.ignored.add(name);
	if (!tools.length)
		asked.cant = `Only its own provider can run the tool "${names[0]}". Ask for a model of that provider by name.`;
}
