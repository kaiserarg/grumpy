// HTTP and server-sent events, as model servers speak them: waiting, giving up, and saying plainly what went wrong.
import { setTimeout as sleep } from "node:timers/promises";
import { type Limit, ProviderError, type Target } from "./adapter.ts";

export type Dialect = "openai" | "gemini" | "openrouter" | "other";
type Place = Omit<Target, "name"> & { name?: string };
type Body = Record<string, unknown>;

/** Milliseconds. Fetch itself gives up after 300 s of silence, so nothing here waits longer for one byte. */
export type Waits = {
	/** Until a cloud provider writes something. */
	first: number;
	/** The same, for a local model that may still be read from disk, or a cloud one asked to think hard. */
	slow: number;
	/** Between chunks, once it is writing. */
	gap: number;
	/** How long to keep asking a server that says it is still loading. */
	loading: number;
	/** After the last word, for the usage that some servers send and others don't. */
	tail: number;
};
export const usualWaits: Waits = { first: 120e3, slow: 290e3, gap: 60e3, loading: 600e3, tail: 5e3 };

const names: Partial<Record<Dialect, string>> = {
	openai: "OpenAI",
	gemini: "Gemini",
	openrouter: "OpenRouter",
};

export function dialectOf(target: Pick<Target, "baseUrl">): Dialect {
	const host = URL.canParse(target.baseUrl) ? new URL(target.baseUrl).hostname : "";
	if (host === "api.openai.com") return "openai";
	if (host === "generativelanguage.googleapis.com") return "gemini";
	if (host === "openrouter.ai") return "openrouter";
	return "other";
}

/** People type "http://127.0.0.1:8080" and mean the "/v1" under it. */
export function address(baseUrl: string, path: string) {
	if (!URL.canParse(baseUrl))
		throw new ProviderError("bad_request", "The provider's address isn't a valid URL.");
	const url = new URL(baseUrl);
	url.pathname = `${url.pathname === "/" ? "/v1" : url.pathname.replace(/\/+$/, "")}${path}`;
	return url;
}

export class Caller {
	readonly place: Place;
	readonly name: string;
	readonly dialect: Dialect;
	readonly waits: Waits;
	readonly signal: AbortSignal;

	constructor(place: Place, dialect: Dialect, signal: AbortSignal, waits: Waits = usualWaits) {
		this.place = place;
		this.dialect = dialect;
		this.name = names[dialect] ?? place.called ?? place.provider;
		this.signal = signal;
		this.waits = waits;
	}

	async getJson(url: URL, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
		const response = await this.#fetch(url, init, AbortSignal.any([this.signal, AbortSignal.timeout(20e3)]));
		const text = await response.text().catch((error) => {
			throw this.#broken(error);
		});
		if (!response.ok) throw this.#refused(response, text);
		const value = parse(text);
		if (value === undefined) throw this.#notAnApi();
		return value;
	}

	/**
	 * Sends a request and gives back the `data` of each event. `soften` may offer a plainer body when this one is refused
	 * for an option the model doesn't know.
	 */
	async send(
		url: URL,
		body: Body,
		soften: (body: Body, complaint: string) => Body | null,
		headers?: Record<string, string>,
	) {
		const stop = new AbortController();
		const signal = AbortSignal.any([this.signal, stop.signal]);
		// Without streaming, nothing comes before everything is written.
		const patient = this.place.local || hard(body) || !body.stream ? this.waits.slow : this.waits.first;
		const loadingUntil = Date.now() + this.waits.loading;
		/** Only while we wait for the server, never while the reader of our events takes its time. */
		const within = async <T>(ms: number, work: Promise<T>) => {
			const timer = setTimeout(
				() =>
					stop.abort(
						new ProviderError("timeout", `${this.name} sent nothing for ${Math.round(ms / 1000)} seconds.`),
					),
				ms,
			);
			try {
				return await work;
			} catch (error) {
				throw this.#broken(error, stop.signal.reason);
			} finally {
				clearTimeout(timer);
			}
		};
		let softened = 0;
		for (;;) {
			const response = await within(
				patient,
				this.#fetch(url, { method: "POST", body: JSON.stringify(body), headers }, signal),
			);
			if (!response.ok) {
				const text = await within(this.waits.gap, response.text());
				if (
					this.place.local &&
					response.status === 503 &&
					/loading/i.test(text) &&
					Date.now() < loadingUntil
				) {
					await sleep(Math.min(1000, this.waits.loading / 10), undefined, { signal: this.signal }).catch(
						(error) => {
							throw this.#broken(error);
						},
					);
					continue;
				}
				const plainer =
					[400, 422].includes(response.status) && softened++ < 5 ? soften(body, complaint(text)) : null;
				if (plainer) {
					body = plainer;
					continue;
				}
				return { limits: limitsOf(response.headers), failed: this.#refused(response, text) };
			}
			const type = response.headers.get("content-type") ?? "";
			if (!response.body || type.includes("text/html")) {
				stop.abort();
				throw this.#notAnApi();
			}
			const reader = response.body.getReader();
			const pace = { writing: false, finished: false };
			const { waits } = this;
			async function* frames() {
				const lines = new Events(type.includes("json") && !type.includes("ndjson"));
				try {
					for (;;) {
						const wait = pace.finished ? waits.tail : pace.writing ? waits.gap : patient;
						const next = await within(wait, reader.read());
						yield* next.done ? lines.end() : lines.push(next.value);
						if (next.done) return;
					}
				} catch (error) {
					// It said everything but the usage, and then hung up or kept the line open.
					if (!pace.finished || (error as ProviderError).code === "stopped") throw error;
				} finally {
					// Closing the connection is what makes a local server stop working on it.
					stop.abort();
				}
			}
			return { limits: limitsOf(response.headers), frames: frames(), pace };
		}
	}

	/** An error a provider reports in the middle of an answer, or in its own words. */
	problem(error: unknown, status = 0, headers = new Headers()): ProviderError {
		const { code, message, details } = readError(error);
		const words = `${code} ${message}`;
		const said = this.#clean(message);
		const { name } = this;
		const model = this.place.name ?? "that model";
		if (Number(code) >= 400 && !status) status = Number(code);
		if (status === 401 || /valid api key|api_key_invalid|invalid_api_key|incorrect api key/i.test(words))
			return new ProviderError(
				"auth",
				this.place.key ? `${name} didn't accept the key.` : `${name} needs a key.`,
			);
		if (
			status === 402 ||
			/insufficient_quota|credit_balance_exhausted|(spend|usage)_limit_exceeded|insufficient credits/i.test(
				words,
			)
		)
			return new ProviderError(
				"rate_limit",
				`${name} says there is no credit left: ${said}`,
				retryAt(headers),
			);
		if (
			/context_length_exceeded|exceed_context_size|maximum context|context (length|window|size)|prompt is too long|too many (input )?tokens|input token count/i.test(
				words,
			) ||
			status === 413
		)
			return new ProviderError("too_long", `This is too long for ${model}: ${said}`);
		if (status === 429 || /rate_?limit|resource_exhausted|slow_down/i.test(code))
			return new ProviderError(
				"rate_limit",
				`${name} asks us to slow down: ${said}`,
				retryAt(headers) ?? retryInfo(details),
			);
		if (status === 403) return new ProviderError("auth", `${name} doesn't allow this: ${said}`);
		if (status === 404 || code === "model_not_found")
			return new ProviderError("unknown", `${name} can't find ${model}: ${said}`);
		if (status === 408 || status === 504 || /timeout/i.test(code))
			return new ProviderError("timeout", `${name} took too long: ${said}`);
		if (status >= 500 || /server_error|overloaded|unavailable|internal/i.test(code))
			return new ProviderError(
				"overloaded",
				`${name} has a problem of its own: ${said}`,
				retryAt(headers) ?? retryInfo(details),
			);
		if (status >= 400) return new ProviderError("bad_request", `${name} refused the request: ${said}`);
		return new ProviderError("unknown", `${name} stopped with an error: ${said}`);
	}

	#refused(response: Response, text: string) {
		if (response.status >= 300 && response.status < 400)
			return new ProviderError(
				"bad_request",
				`${this.name}'s address sends us elsewhere. Put the final address in its settings.`,
			);
		const problem = this.problem(parse(text) ?? text, response.status, response.headers);
		const { key } = this.place;
		const kept = ["retry-after", "retry-after-ms", "x-should-retry"].flatMap((name) => {
			const value = response.headers.get(name);
			return value ? [[name, value]] : [];
		});
		problem.raw = {
			status: response.status,
			body: key ? text.replaceAll(key, "(key)") : text,
			headers: Object.fromEntries(kept),
		};
		return problem;
	}

	async #fetch(url: URL, init: RequestInit, signal: AbortSignal) {
		const headers: Record<string, string> = {
			...(this.place.key && !new Headers(init.headers).has("x-goog-api-key")
				? { authorization: `Bearer ${this.place.key}` }
				: {}),
			...(init.body ? { "content-type": "application/json" } : {}),
			...(init.headers as Record<string, string>),
		};
		try {
			// Not followed: a redirect could carry the conversation to another host.
			return await fetch(url, { ...init, headers, signal, redirect: "manual" });
		} catch (error) {
			throw this.#broken(error, signal.reason);
		}
	}

	#broken(error: unknown, reason?: unknown): ProviderError {
		if (this.signal.aborted) return new ProviderError("stopped", "Stopped.");
		if (reason instanceof ProviderError) return reason;
		if (error instanceof ProviderError) return error;
		if ((error as Error)?.name === "TimeoutError")
			return new ProviderError("timeout", `${this.name} took too long to answer.`);
		const cause = (error as { cause?: { code?: string } })?.cause?.code ?? "";
		const host = URL.canParse(this.place.baseUrl) ? new URL(this.place.baseUrl).host : "its address";
		if (/HEADERS_TIMEOUT|BODY_TIMEOUT/.test(cause))
			return new ProviderError("timeout", `${this.name} took too long to answer.`);
		if (cause === "ECONNREFUSED")
			return new ProviderError(
				"unreachable",
				this.place.local
					? `Nothing is answering at ${host}. Is ${this.name} running?`
					: `Nothing is answering at ${host}.`,
			);
		if (cause === "ENOTFOUND" || cause === "EAI_AGAIN")
			return new ProviderError("unreachable", `Can't find ${host}. Is this computer online?`);
		return new ProviderError("unreachable", `The connection to ${this.name} broke${cause && ` (${cause})`}.`);
	}

	#notAnApi() {
		return new ProviderError("unreachable", `What answers at ${this.name}'s address isn't a model server.`);
	}

	/** Some providers quote part of the key back at us. */
	#clean(text: string) {
		let clean = text;
		if (this.place.key) clean = clean.replaceAll(this.place.key, "(key)");
		clean = clean
			.replace(/\b(sk|gsk|xai|key)-[\w*.-]{6,}|\bAIza[\w*.-]{6,}|\bBearer\s+\S+/g, "(key)")
			.replace(/\s+/g, " ")
			.trim();
		return clean.length > 300 ? `${clean.slice(0, 300)}…` : clean || "it didn't say why.";
	}
}

const hard = (body: Body) =>
	/high|max/.test(String(body.reasoning_effort ?? (body.reasoning as { effort?: string })?.effort ?? ""));

export function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** `{error: {code, type, message}}`, `[{error}]` (Gemini), `{error: "text"}` (Ollama), or just text. */
function readError(value: unknown): { code: string; message: string; details: unknown } {
	if (Array.isArray(value)) return readError(value[0]);
	if (value && typeof value === "object") {
		const error = value as Record<string, unknown>;
		if (error.error) return readError(error.error);
		const inner = (error.metadata as { raw?: unknown } | undefined)?.raw;
		const message = [error.message ?? error.detail, typeof inner === "string" ? inner : ""]
			.filter((part) => typeof part === "string" && part)
			.join(" ");
		// Both, since either may hold the word that matters, and a number first when there is one.
		const code = [error.code, error.type, error.status].filter((part) => part != null).join(" ");
		return { code: /^\d+$/.test(code) ? code : code.trim(), message, details: error.details };
	}
	return { code: "", message: typeof value === "string" ? value : "", details: undefined };
}

function complaint(text: string) {
	const value = parse(text);
	const { code, message } = readError(value ?? text);
	const param = (value as { error?: { param?: unknown } } | undefined)?.error?.param;
	return `${code} ${typeof param === "string" ? param : ""} ${message}`;
}

/** "6m0s", "1.5s", "20ms", "1h2m". Null when it isn't one. */
export function duration(text: string | null): number | null {
	if (!text || !/^(\d+(\.\d+)?(ms|s|m|h|d))+$/.test(text)) return null;
	const unit = { ms: 1, s: 1000, m: 60e3, h: 3600e3, d: 86400e3 };
	let total = 0;
	for (const [, amount, name] of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g))
		total += Number(amount) * unit[name as keyof typeof unit];
	return total;
}

function retryAt(headers: Headers): Date | undefined {
	const ms = Number(headers.get("retry-after-ms") ?? Number.NaN);
	if (ms >= 0) return new Date(Date.now() + ms);
	const after = headers.get("retry-after");
	if (after) {
		const at = /^\d+(\.\d+)?$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
		if (!Number.isNaN(at)) return new Date(at);
	}
	// OpenRouter: milliseconds since 1970.
	const reset = Number(headers.get("x-ratelimit-reset"));
	return reset > 1e12 ? new Date(reset) : undefined;
}

/** Gemini puts it in the body. */
function retryInfo(details: unknown): Date | undefined {
	if (!Array.isArray(details)) return;
	for (const one of details) {
		const wait = duration(typeof one?.retryDelay === "string" ? one.retryDelay : null);
		if (wait !== null) return new Date(Date.now() + wait);
	}
}

export function limitsOf(headers: Headers): Limit[] {
	const limits: Limit[] = [];
	const number = (name: string) => {
		const value = headers.get(name);
		return value !== null && /^\d+$/.test(value) ? Number(value) : null;
	};
	for (const unit of ["requests", "tokens"] as const) {
		const amount = number(`x-ratelimit-limit-${unit}`);
		const left = number(`x-ratelimit-remaining-${unit}`);
		const reset = duration(headers.get(`x-ratelimit-reset-${unit}`));
		if (!amount || left === null || reset === null) continue;
		// The headers don't say per what. How fast it fills up again does, for requests: Groq counts them by the day.
		const used = amount - left;
		const window = used > 0 ? (amount * reset) / used : reset;
		limits.push({
			unit,
			amount,
			left,
			reset: new Date(Date.now() + reset).toISOString(),
			span: unit === "requests" && window > 3600e3 ? "day" : "minute",
		});
	}
	const amount = number("x-ratelimit-limit");
	const left = number("x-ratelimit-remaining");
	const reset = number("x-ratelimit-reset");
	if (amount && left !== null && reset && reset > 1e12)
		limits.push({
			unit: "requests",
			amount,
			left,
			reset: new Date(reset).toISOString(),
			span: reset - Date.now() > 90e3 ? "day" : "minute",
		});
	return limits;
}

/** Characters in one event, or in an answer that comes in one piece. */
const longest = 64 * 1024 * 1024;

/** Server-sent events from any cut of the bytes. Also takes a whole JSON answer, from servers that don't stream. */
export class Events {
	#decoder = new TextDecoder();
	#rest = "";
	/** It ends in a CR that may be half of a CRLF. */
	#halfEnd = false;
	#data: string[] = [];
	#whole: boolean;
	constructor(whole = false) {
		this.#whole = whole;
	}

	*push(bytes: Uint8Array): Generator<string> {
		yield* this.#read(this.#decoder.decode(bytes, { stream: true }));
	}

	*end(): Generator<string> {
		yield* this.#read(this.#decoder.decode());
		if (this.#whole) {
			if (this.#rest.trim()) yield this.#rest;
			return;
		}
		if (this.#rest) yield* this.#line(this.#rest);
		yield* this.#line("");
	}

	*#read(text: string): Generator<string> {
		// Most of a long line comes in pieces without an end. Those are only put aside, not searched again each time.
		const more = !this.#whole && !this.#halfEnd && !/[\r\n]/.test(text);
		this.#rest += text;
		if (this.#rest.length > longest)
			throw new ProviderError("unknown", "The answer had a part that is too large to read.");
		if (this.#whole || more) return;
		let from = 0;
		for (;;) {
			const at = this.#rest.slice(from).search(/[\r\n]/) + from;
			if (at < from) break;
			// A lone CR at the end may be half of a CRLF.
			if (this.#rest[at] === "\r" && at === this.#rest.length - 1) break;
			const line = this.#rest.slice(from, at);
			from = at + (this.#rest.startsWith("\r\n", at) ? 2 : 1);
			yield* this.#line(line);
		}
		this.#rest = this.#rest.slice(from);
		this.#halfEnd = this.#rest.endsWith("\r");
	}

	*#line(line: string): Generator<string> {
		if (line === "") {
			if (this.#data.length) yield this.#data.join("\n");
			this.#data = [];
		} else if (line.startsWith("data:")) this.#data.push(line.slice(line[5] === " " ? 6 : 5));
		// Ollama breaks off with a bare line of JSON.
		else if (line.startsWith("{")) yield line;
	}
}
