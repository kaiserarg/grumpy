// The hub as one address for other programs: /v1, in OpenAI's and Anthropic's own formats.
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Message, RunEvent, RunRequest } from "../../shared/llm.ts";
import { dispatch } from "../dispatch.ts";
import type { Hub } from "../hub.ts";
import { ProviderError } from "../providers/adapter.ts";
import { models, target } from "../providers/models.ts";
import { estimate } from "../quota/estimate.ts";
import { modeFor } from "../quota/mode.ts";
import { hides } from "../redact.ts";
import { hash, token } from "../secrets.ts";
import { anthropic } from "./anthropic.ts";
import { chat } from "./chat.ts";
import { type Caller, callerOf } from "./keys.ts";
import { entries, resolve } from "./models.ts";
import { event, isJson, type Json, type Protocol, Refused, statusOf, type Trouble } from "./protocol.ts";
import { Recall } from "./recall.ts";
import { responses } from "./responses.ts";

/** A conversation full of pictures. Anthropic takes 32 MB, OpenAI 50. */
const largest = 50 * 1024 * 1024;

type Vars = { Variables: { caller: Caller } };
type Failed = Extract<RunEvent, { type: "error" }>;

export type GatewayOptions = {
	/** Programs give up on a silent connection, some after a minute, so something is said this often. Milliseconds. */
	quiet?: number;
};

export function gateway(hub: Hub, { quiet = 15_000 }: GatewayOptions = {}) {
	const recall = new Recall();

	/** The model by name, the thread, and the request as the hub has it. */
	function prepare(c: Context<Vars>, protocol: Protocol, body: Json) {
		const caller = c.get("caller");
		const asked = protocol.read(body, c.req.raw.headers);
		const { model, mode } = resolve(hub, caller, asked.model, protocol.speaks);
		const thread = hash(JSON.stringify([caller.id, asked.thread ?? opening(asked.request.messages)]));
		const headers = protocol.headers.flatMap((name) => {
			const value = c.req.header(name);
			return value ? [[name, value]] : [];
		});
		const request: RunRequest = {
			...asked.request,
			messages: recall.restore(thread, asked.request.messages),
			model,
			mode,
			thread,
			private: caller.private,
			who: { type: "app", id: caller.id },
		};
		// Only a model that was asked for by name gets the request as it is. Whoever says "auto" can't know which it will be.
		if (model !== "auto")
			request.raw = {
				protocol: protocol.speaks,
				path: protocol.path,
				body,
				cant: asked.cant,
				headers: Object.fromEntries(headers),
			};
		return { asked, request };
	}

	/** The provider and model that would take this request as it is. */
	function direct(request: RunRequest) {
		const model = request.raw && models(hub).find((one) => one.id === request.model);
		if (!model) return;
		const to = target(hub, model);
		const adapter = hub.adapters[to.protocol];
		return adapter.takes?.(to, request.raw!) ? { to, adapter, raw: request.raw! } : undefined;
	}

	async function ask(c: Context<Vars>, protocol: Protocol): Promise<Response> {
		const body = await bodyOf(c);
		const { asked, request } = prepare(c, protocol, body);
		const straight = !!direct(request);
		if (asked.cant && !straight) throw new Refused("bad_request", asked.cant);

		const gone = new AbortController();
		c.req.raw.signal.addEventListener("abort", () => gone.abort(), { once: true });
		const about = { model: request.model, at: hub.now(), id: token(), input: estimate(request).input };
		const events = dispatch(hub, {
			...request,
			signal: gone.signal,
			answer: protocol.speaks === "anthropic" ? `msg_${about.id}` : undefined,
		});
		const headers: Record<string, string> = {};
		const ignored = () => {
			if (asked.ignored.size) headers["x-roundhouse-ignored"] = plain([...asked.ignored].join(", "));
		};
		const plain = (words: string) => words.replace(/[^\x20-\x7e]/g, "?"); // all that a header can hold
		if (!straight) ignored();
		/** What isn't part of the answer. True when it was one of those. */
		const aside = (one: RunEvent): boolean => {
			if (one.type === "routed" || one.type === "switched") {
				const why = one.type === "routed" ? one.decision.why : `${one.from} couldn't: ${one.why}`;
				about.model = one.type === "routed" ? one.decision.chosen : one.to;
				headers["x-roundhouse-model"] = plain(about.model);
				headers["x-roundhouse-why"] = plain(why);
				if (asked.cant && about.model !== request.model) throw new Refused("bad_request", asked.cant);
				return true;
			}
			if (one.type === "secrets" && one.kept) ignored(); // it is translated then, to take them out
			return !["text", "thinking", "tool_call", "raw", "done", "error"].includes(one.type);
		};

		if (!asked.stream) {
			let whole: string | undefined;
			for await (const one of events) {
				if (aside(one)) continue;
				if (one.type === "raw") whole = one.data;
				if (one.type === "error") return refusal(protocol, one, headers);
				if (one.type === "done") {
					if (whole !== undefined)
						return new Response(whole, { headers: { ...headers, "content-type": "application/json" } });
					recall.keep(request.thread!, one.message);
					headers["x-roundhouse-model"] = plain(one.model);
					return Response.json(protocol.write(body, { ...about, model: one.model }).whole(one), {
						headers,
					});
				}
			}
			throw new Error("dispatch ended without a last event");
		}

		// The status goes first and can't be taken back, so wait for the first word, or for as long as a program may wait.
		let next = events.next();
		const patience = Date.now() + quiet;
		let first: RunEvent | undefined;
		for (;;) {
			const got = await within(next, patience - Date.now());
			if (!got) break;
			const more = !got.done && aside(got.value);
			next = events.next();
			if (more) continue;
			first = got.value ?? undefined;
			break;
		}
		if (first?.type === "error") return refusal(protocol, first, headers);

		const writer = protocol.write(body, about);
		let begun = false;
		const begin = () => {
			if (begun) return "";
			begun = true;
			return writer.start();
		};
		let passed = false;
		const words = (one: RunEvent): string => {
			switch (one.type) {
				case "raw":
					passed = true;
					return event(one.event, one.data);
				case "text":
					return one.text && begin() + writer.text(one.text);
				case "thinking":
					return one.text && begin() + writer.thinking(one.text);
				case "tool_call":
					return begin() + writer.call(one);
				case "done":
					if (passed) return "";
					recall.keep(request.thread!, one.message);
					return begin() + writer.end(one);
				case "error": {
					const type = one.code !== "auth" && one.raw ? typeOf(one.raw.body) : undefined;
					if (type !== undefined) return event(type, one.raw!.body);
					return (passed ? "" : begin()) + writer.fail(troubleOf(one));
				}
				default:
					aside(one);
					return "";
			}
		};
		async function* answer() {
			try {
				if (first) yield words(first);
				for (;;) {
					const got = await within(next, quiet);
					if (!got) {
						yield protocol.ping;
						continue;
					}
					if (got.done) return;
					yield words(got.value);
					next = events.next();
				}
			} catch (error) {
				if (!(error instanceof Refused)) throw error;
				yield writer.fail(error.trouble);
			}
		}
		const frames = answer();
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			async pull(controller) {
				for (;;) {
					const { value, done } = await frames.next();
					if (done) return controller.close();
					if (value) return controller.enqueue(encoder.encode(value));
				}
			},
			async cancel() {
				gone.abort();
				// Read to its end all the same, so that what it cost is written down.
				while (!(await events.next()).done);
			},
		});
		return new Response(stream, {
			headers: {
				...headers,
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-cache",
			},
		});
	}

	async function count(c: Context<Vars>): Promise<Response> {
		const body = await bodyOf(c);
		const { request } = prepare(c, anthropic, body);
		const there = direct(request);
		// Counting sends all of it to the provider, so what may not go there isn't counted there either.
		const secret = there && !there.to.local && hides(hub, request);
		const counted =
			there?.adapter.count && !secret && modeFor(hub, request) !== "local"
				? await there.adapter.count(there.to, there.raw, c.req.raw.signal).catch((error) => {
						if (!(error instanceof ProviderError)) throw error;
						return error;
					})
				: undefined;
		// The provider's own words, when the request itself is at fault. When it can't be reached, a guess will do.
		if (counted instanceof ProviderError && counted.raw?.status === 400)
			return refusal(anthropic, { type: "error", ...pick(counted) });
		return c.json({
			input_tokens: typeof counted === "number" ? counted : estimate(request).input,
		});
	}

	const app = new Hono<Vars>();
	const speaker = (c: Context) =>
		c.req.path.startsWith("/v1/messages") || c.req.header("anthropic-version") ? anthropic : chat;
	const refuse = (c: Context, trouble: Trouble) => refusal(speaker(c), { type: "error", ...trouble });
	app.onError((error, c) => {
		if (error instanceof Refused) return refuse(c, error.trouble);
		console.error(error);
		return refuse(c, {
			code: "unknown",
			message: "Something went wrong in the hub. The details are in its terminal.",
		});
	});
	return (
		app
			.use(async (c, next) => {
				const key =
					/^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? c.req.header("x-api-key");
				const caller = key ? callerOf(hub, key) : undefined;
				if (!caller)
					throw new Refused(
						"no_key",
						key
							? "The hub doesn't know this key. It may have been removed."
							: "This needs a key. Make one in Roundhouse, under Settings, Other apps.",
					);
				c.set("caller", caller);
				await next();
			})
			.use(
				bodyLimit({
					maxSize: largest,
					onError: (c) => refuse(c, { code: "too_large", message: "This request is larger than 50 MB." }),
				}),
			)
			.post("/messages", (c) => ask(c, anthropic))
			.post("/messages/count_tokens", count)
			.post("/chat/completions", (c) => ask(c, chat))
			.post("/responses", (c) => ask(c, responses))
			.get("/models", (c) => {
				const data = entries(hub, c.get("caller"));
				return c.json({
					object: "list",
					data,
					has_more: false,
					first_id: data[0]?.id ?? null,
					last_id: data.at(-1)?.id ?? null,
				});
			})
			// A model's id has slashes in it.
			.get("/models/:id{.+}", (c) => {
				const { id } = c.req.param();
				const all = entries(hub, c.get("caller"));
				const { model, mode } = resolve(hub, c.get("caller"), id, speaker(c).speaks);
				const wanted = mode ? `auto:${mode}` : model;
				return c.json(all.find((one) => one.id === wanted) ?? {});
			})
			.all("*", (c) =>
				refuse(c, {
					code: "not_found",
					message: `The hub doesn't have ${c.req.method} ${c.req.path}. It has /v1/chat/completions, /v1/responses, /v1/messages and /v1/models.`,
				}),
			)
	);
}

async function bodyOf(c: Context): Promise<Json> {
	const body = await c.req.json().catch(() => null);
	if (!isJson(body)) throw new Refused("bad_request", "The body has to be a JSON object.");
	if (deeper(body, 500)) throw new Refused("bad_request", "The body is nested too deeply.");
	return body;
}

/** JSON can be read at any depth, but not written again or walked through: that would end in an error far from here. */
function deeper(value: object, most: number): boolean {
	let level: object[] = [value];
	for (let depth = 0; level.length; depth++) {
		if (depth > most) return true;
		const next: object[] = [];
		for (const one of level)
			for (const inner of Object.values(one)) if (inner && typeof inner === "object") next.push(inner);
		level = next;
	}
	return false;
}

/** Tells one conversation from another when the program doesn't: how it began never changes. */
function opening(messages: Message[]) {
	const first = messages.findIndex((message) => message.role !== "system");
	return messages.slice(0, first + 1);
}

/** The next event, or null when it doesn't come in time. The promise stays good for another try. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>((done) => {
		timer = setTimeout(done, Math.max(0, ms), null);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** The name of an event in a provider's own format. Undefined when it isn't JSON, such as a proxy's web page. */
function typeOf(body: string): string | null | undefined {
	try {
		const { type } = JSON.parse(body);
		return typeof type === "string" ? type : null;
	} catch {}
}

const troubleOf = ({ code, message, retryAt }: Failed): Trouble => ({ code, message, retryAt });
const pick = ({ code, message, raw }: ProviderError) => ({ code, message, raw });

/** Turned down before a word was written, so there is still a status to say it with. */
function refusal(
	protocol: Protocol,
	trouble: Omit<Trouble, "code"> & { type: "error"; code: Trouble["code"]; raw?: Failed["raw"] },
	headers: Record<string, string> = {},
): Response {
	const json: Record<string, string> = { ...headers, "content-type": "application/json" };
	// A provider that turns down the hub's key would make a program doubt its own.
	if (trouble.raw?.status && trouble.code !== "auth" && typeOf(trouble.raw.body) !== undefined)
		return new Response(trouble.raw.body, {
			status: trouble.raw.status,
			headers: { ...json, ...trouble.raw.headers },
		});
	let status = statusOf[trouble.code];
	if (status === 529 && protocol.speaks === "openai") status = 503;
	if (trouble.retryAt)
		json["retry-after"] = String(Math.max(1, Math.ceil((Date.parse(trouble.retryAt) - Date.now()) / 1000)));
	// A used-up limit or a wrong request is the same a second later. Their programs try twice more unless told.
	if (trouble.code === "quota" || trouble.code === "auth") json["x-should-retry"] = "false";
	return new Response(JSON.stringify(protocol.refuse(trouble)), { status, headers: json });
}
