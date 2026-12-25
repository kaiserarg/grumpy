// The real SDK against a server on this machine. The event streams are written from Anthropic's public docs, not recorded.
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test, vi } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import {
	type AdapterEvent,
	type Call,
	ProviderError,
	type Target,
} from "../../src/server/providers/adapter.ts";
import { anthropicAdapter, rulesFor } from "../../src/server/providers/anthropic.ts";
import type { Message } from "../../src/shared/llm.ts";
import { addModel, collect, testHub, user } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: request bodies are picked apart in the assertions
type Json = Record<string, any>;
type Reply = {
	status?: number;
	headers?: Record<string, string>;
	json?: Json;
	events?: Json[];
	cut?: boolean;
};

async function play(...replies: Reply[]) {
	const seen: { path: string; headers: IncomingHttpHeaders; body: Json }[] = [];
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const chunk of request) text += chunk;
		seen.push({ path: request.url!, headers: request.headers, body: text ? JSON.parse(text) : {} });
		const reply = replies[Math.min(seen.length, replies.length) - 1]!;
		response.writeHead(reply.status ?? 200, {
			"content-type": reply.events ? "text/event-stream" : "application/json",
			...reply.headers,
		});
		if (!reply.events) return void response.end(JSON.stringify(reply.json));
		for (const event of reply.events)
			response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
		if (!reply.cut) response.end();
	});
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const usage = (input: number, output: number, more: Json = {}) => ({
	input_tokens: input,
	output_tokens: output,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
	...more,
});
const deltas: Record<string, (block: Json) => Json[]> = {
	text: ({ text }) => [{ type: "text_delta", text }],
	thinking: ({ thinking, signature }) => [
		{ type: "thinking_delta", thinking },
		{ type: "signature_delta", signature },
	],
	tool_use: ({ input }) => {
		const json = JSON.stringify(input);
		return [json.slice(0, 5), json.slice(5)].map((partial_json) => ({
			type: "input_json_delta",
			partial_json,
		}));
	},
	fallback: () => [],
};
const empty: Record<string, Json> = {
	text: { text: "" },
	thinking: { thinking: "", signature: "" },
	tool_use: { input: {} },
};
/** A whole answer, as the docs show it on the wire. */
const answer = (
	blocks: Json[],
	stop: string,
	more: { model?: string; usage?: Json; delta?: Json; start?: Json } = {},
): Json[] => [
	{
		type: "message_start",
		message: {
			id: "msg_1",
			type: "message",
			role: "assistant",
			model: more.model ?? "claude-opus-5-6",
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: more.start ?? usage(20, 1),
		},
	},
	{ type: "ping" },
	...blocks.flatMap((block, index) => [
		{ type: "content_block_start", index, content_block: { ...block, ...empty[block.type] } },
		...deltas[block.type]!(block).map((delta) => ({ type: "content_block_delta", index, delta })),
		{ type: "content_block_stop", index },
	]),
	{
		type: "message_delta",
		delta: { stop_reason: stop, stop_sequence: null, ...more.delta },
		usage: more.usage ?? usage(20, 9),
	},
	{ type: "message_stop" },
];

const adapter = anthropicAdapter(() => true);
const at = (baseUrl: string, name = "claude-opus-5-6"): Target => ({
	provider: "anthropic",
	baseUrl,
	key: "sk-test",
	name,
	local: false,
});
const call = (messages: Message[], more: Partial<Call> = {}): Call => ({
	messages,
	signal: new AbortController().signal,
	...more,
});
async function run(target: Target, asked: Call, by = adapter) {
	const events: AdapterEvent[] = [];
	for await (const event of by.stream(target, asked)) events.push(event);
	const done = events.at(-1)!;
	if (done.type !== "done") throw new Error("no done");
	return { events, done, text: events.map((event) => (event.type === "text" ? event.text : "")).join("") };
}
const failure = async (target: Target, asked: Call) => {
	const error = await run(target, asked).catch((error) => error);
	expect(error).toBeInstanceOf(ProviderError);
	return error as ProviderError;
};

const thought = { type: "thinking", thinking: "Look first.", signature: "c2ln" };
const tool = {
	name: "read",
	description: "Read a file",
	schema: { properties: { path: { type: "string" } } },
};

test("streams thinking, text and a tool call, and the next turn sends them back unchanged", async () => {
	const { url, seen } = await play({
		events: answer(
			[
				thought,
				{ type: "text", text: "Reading." },
				{ type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } },
			],
			"tool_use",
			{ usage: usage(20, 9, { cache_read_input_tokens: 300, cache_creation_input_tokens: 40 }) },
		),
	});
	const system: Message = { role: "system", content: [{ type: "text", text: "Be brief." }] };
	const asked = [system, user("What is in a.ts?")];
	const { events, done } = await run(at(url), call(asked, { tools: [tool], effort: "high" }));
	expect(events.slice(0, -1)).toEqual([
		{ type: "thinking", text: "Look first." },
		{ type: "text", text: "Reading." },
		{ type: "tool_call", id: "toolu_1", name: "read", args: { path: "a.ts" } },
	]);
	expect(done).toMatchObject({
		stop: "tool",
		usage: { input: 20, output: 9, cacheRead: 300, cacheWrite: 40 },
	});
	expect(seen[0]!.body).toMatchObject({
		model: "claude-opus-5-6",
		stream: true,
		max_tokens: 128_000,
		system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }],
		cache_control: { type: "ephemeral" },
		thinking: { type: "adaptive", display: "summarized" },
		output_config: { effort: "high" },
		fallbacks: "default",
		tools: [{ name: "read", input_schema: { type: "object" } }],
	});
	expect(seen[0]!.headers.authorization).toBe("Bearer sk-test");

	const result: Message = {
		role: "tool",
		content: [{ type: "tool_result", callId: "toolu_1", content: "hi" }],
	};
	// What the hub stores is JSON, so the thinking has to survive that.
	const kept = JSON.parse(JSON.stringify(done.message)) as Message;
	await run(at(url), call([...asked, kept, result], { tools: [tool] }));
	const [first, second] = [seen[0]!.body, seen[1]!.body];
	expect(second.system).toEqual(first.system);
	expect(second.tools).toEqual(first.tools);
	expect(second.messages[0]).toEqual(first.messages[0]);
	expect(second.messages.slice(1)).toEqual([
		{
			role: "assistant",
			content: [
				thought,
				{ type: "text", text: "Reading." },
				{ type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } },
			],
		},
		{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "hi" }] },
	]);

	await run(at(url, "claude-sonnet-5-6"), call([...asked, kept, result], { tools: [tool] }));
	expect(JSON.stringify(seen[2]!.body.messages)).not.toContain("Look first");
});

test("each model gets only what it accepts", async () => {
	const { url, seen } = await play({ events: answer([{ type: "text", text: "ok" }], "end_turn") });
	const body = async (name: string, more: Partial<Call> = {}) => {
		await run(at(url, name), call([user("hi")], more));
		return seen.at(-1)!;
	};
	const haiku = await body("claude-haiku-4-5", { effort: "high", maxOutput: 8000 });
	expect(haiku.body).toMatchObject({ max_tokens: 8000, thinking: { type: "enabled", budget_tokens: 6976 } });
	expect(haiku.body).not.toHaveProperty("output_config");
	expect(haiku.body).not.toHaveProperty("fallbacks");
	expect((await body("claude-haiku-4-5", { effort: "high", maxOutput: 100 })).body).not.toHaveProperty(
		"thinking",
	);
	expect((await body("claude-opus-4-6", { effort: "xhigh" })).body.output_config).toEqual({ effort: "high" });
	const small = await body("claude-haiku-5-5");
	expect(small.body).not.toHaveProperty("fallbacks"); // a 400 or no use on Haiku
	expect(small.headers["anthropic-beta"]).not.toContain("fallback");
	for (const { body } of seen)
		for (const gone of ["temperature", "top_p", "tool_choice"]) expect(body).not.toHaveProperty(gone);
	expect(rulesFor("claude-3-haiku-20240307", true)).toMatchObject({ thinking: "none", efforts: [] });
	expect(rulesFor("claude-sonnet-4-5-20250929", true)).toMatchObject({
		thinking: "budget",
		maxOutput: 64_000,
	});
	expect(rulesFor("claude-sonnet-5", true)).toMatchObject({ midSystem: false, fallbacks: false });
});

test("another company's server gets no beta features", async () => {
	const { url, seen } = await play({ events: answer([{ type: "text", text: "ok" }], "end_turn") });
	await run(at(`${url}/anthropic/v1/`, "glm-9"), call([user("hi")], { effort: "high" }), anthropicAdapter());
	expect(seen[0]!.path).toMatch(/^\/anthropic\/v1\/messages/);
	expect(seen[0]!.headers).not.toHaveProperty("anthropic-beta");
	expect(Object.keys(seen[0]!.body).sort()).toEqual(["max_tokens", "messages", "model", "stream"]);
});

test("one-off requests don't pay for a cache nobody will read", async () => {
	const { url, seen } = await play({ events: answer([{ type: "text", text: "ok" }], "end_turn") });
	await run(at(url), call([user("hi")]));
	await run(at(url), call([user("hi")], { thread: "c1" }));
	expect(seen.map(({ body }) => body.cache_control)).toEqual([undefined, { type: "ephemeral" }]);
});

test("repairs a history the API would refuse", async () => {
	const { url, seen } = await play({ events: answer([{ type: "text", text: "ok" }], "end_turn") });
	const says = (text: string): Message => ({ role: "system", content: [{ type: "text", text }] });
	const history: Message[] = [
		user("go"),
		{
			role: "assistant",
			content: [
				{ type: "text", text: "  " },
				{ type: "tool_call", id: "call:1", name: "a", args: "not an object" },
				{ type: "tool_call", id: "call:2", name: "b", args: { x: 1 } },
			],
		},
		{ role: "tool", content: [{ type: "tool_result", callId: "call:2", content: "2" }] },
		user("stop that"),
		{ role: "assistant", content: [] },
		says("Now in a hurry."),
		user("next"),
		says("Answer in French."),
	];
	await run(at(url), call(history));
	expect(seen[0]!.body.messages).toEqual([
		{ role: "user", content: [{ type: "text", text: "go" }] },
		{
			role: "assistant",
			content: [
				{ type: "tool_use", id: "call_1", name: "a", input: {} },
				{ type: "tool_use", id: "call_2", name: "b", input: { x: 1 } },
			],
		},
		{
			role: "user",
			content: [
				{ type: "tool_result", tool_use_id: "call_2", content: "2" },
				{ type: "tool_result", tool_use_id: "call_1", content: "This call didn't run.", is_error: true },
				{ type: "text", text: "stop that" },
			],
		},
		{
			role: "user",
			content: [
				{ type: "text", text: "<system-reminder>\nNow in a hurry.\n</system-reminder>" },
				{ type: "text", text: "next" },
			],
		},
		{ role: "system", content: "Answer in French." },
	]);
	await run(at(url, "claude-sonnet-5"), call(history));
	expect(seen[1]!.body.messages.at(-1).role).toBe("user");
});

const handover = (category: string) => ({
	type: "fallback",
	from: { model: "claude-opus-5-6" },
	to: { model: "claude-opus-4-8" },
	trigger: { type: "refusal", category },
});

test("when another model takes over halfway, the ledger has both, at their own prices", async () => {
	const { url, seen } = await play({
		events: answer(
			[
				thought,
				{ type: "text", text: "Start with " },
				{ type: "tool_use", id: "toolu_old", name: "read", input: { path: "x" } },
				handover("cyber"),
				{ type: "thinking", thinking: "", signature: "bmV3" },
				{ type: "text", text: "bounds checks." },
			],
			"end_turn",
			{
				usage: usage(412, 264, {
					iterations: [
						{ type: "message", model: "claude-opus-5-6", ...usage(1000, 50) },
						{ type: "fallback_message", model: "claude-opus-4-8", ...usage(412, 264) },
					],
				}),
			},
		),
	});
	const { hub } = testHub();
	hub.adapters.anthropic = adapter;
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, needs_key, key_sealed) VALUES ('anthropic', 'Anthropic', 'anthropic', ?, 1, ?)",
		url,
		hub.secrets.seal("sk-test", "provider:anthropic"),
	);
	addModel(hub, "anthropic/claude-opus-5-6", {
		price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
	});
	addModel(hub, "anthropic/claude-opus-4-8", {
		price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
		enabled: false,
	});
	const who = { type: "chat", id: "c1" } as const;
	const asked = [user("How do overflows work?")];
	const { last, text } = await collect(
		dispatch(hub, { model: "anthropic/claude-opus-5-6", messages: asked, who }),
	);
	if (last.type !== "done") throw new Error(JSON.stringify(last));
	expect(text).toBe("Start with bounds checks.");
	expect(last.model).toBe("anthropic/claude-opus-4-8");
	expect(last.note).toContain("declined");
	expect(last.cost).toBeCloseTo((1000 * 4 + 50 * 20 + 412 * 5 + 264 * 25) / 1e6);
	expect(hub.db.all("SELECT model, status, input, output FROM ledger ORDER BY id")).toEqual([
		{ model: "anthropic/claude-opus-5-6", status: "error", input: 1000, output: 50 },
		{ model: "anthropic/claude-opus-4-8", status: "ok", input: 412, output: 264 },
	]);
	// Going back: nothing of the declined part but its text, and the marker where it was.
	await collect(
		dispatch(hub, {
			model: "anthropic/claude-opus-5-6",
			messages: [...asked, last.message, user("more")],
			who,
		}),
	);
	const back = seen[1]!.body.messages[1].content;
	expect(back.map((block: Json) => block.type)).toEqual(["text", "fallback", "thinking", "text"]);
	expect(back[1]).toEqual(handover("cyber"));
	expect(back[2]).toEqual({ type: "thinking", thinking: "", signature: "bmV3" });
});

test("a refusal keeps nothing, says why, and is only charged when the docs say so", async () => {
	const refuse = (category: string, output: number, blocks: Json[] = []) =>
		answer(blocks, "refusal", {
			delta: { stop_details: { type: "refusal", category, explanation: "This could enable harm." } },
			usage: usage(412, output),
		});
	const { url } = await play(
		{ events: refuse("cyber", 0) },
		{ events: refuse("bio", 0) },
		{ events: refuse("cyber", 7, [{ type: "text", text: "First, " }]) },
	);
	const free = await run(at(url), call([user("hi")]));
	expect(free.done).toMatchObject({
		stop: "refusal",
		note: "This could enable harm.",
		message: { content: [] },
	});
	expect(free.done.usage.input).toBe(0);
	expect((await run(at(url), call([user("hi")]))).done.usage.input).toBe(412);
	expect((await run(at(url), call([user("hi")]))).done).toMatchObject({
		message: { content: [] },
		usage: { input: 412, output: 7 },
	});
});

test("an answer that is cut off keeps no half tool call", async () => {
	const { url } = await play({
		events: answer(
			[
				{ type: "text", text: "Now" },
				thought,
				{ type: "tool_use", id: "t", name: "read", input: { path: "a" } },
			],
			"max_tokens",
		),
	});
	const { events, done } = await run(at(url), call([user("hi")], { tools: [tool] }));
	expect(events.some((event) => event.type === "tool_call")).toBe(false);
	expect(done).toMatchObject({ stop: "length", message: { content: [{ type: "text", text: "Now" }] } });
});

test("a schema: sent the way the API takes it, and a failed one is an error that was still charged", async () => {
	const { url, seen } = await play(
		{ events: answer([{ type: "text", text: '{"n":1}' }], "end_turn") },
		{ events: answer([{ type: "text", text: '{"n":' }], "schema_enforcement_failed") },
	);
	const format = {
		name: "n",
		schema: { type: "object", properties: { n: { type: "integer", minimum: 0 } }, required: ["n"] },
	};
	expect((await run(at(url), call([user("hi")], { format }))).text).toBe('{"n":1}');
	const sent = seen[0]!.body.output_config.format;
	expect(sent.schema.additionalProperties).toBe(false);
	expect(sent.schema.properties.n).not.toHaveProperty("minimum");

	const error = await failure(at(url), call([user("hi")], { format }));
	expect(error.billed).toEqual([
		{ name: "claude-opus-5-6", usage: { input: 20, output: 9, cacheRead: 0, cacheWrite: 0 } },
	]);
});

test("errors become ours, once each, with when to try again", async () => {
	const problem = (type: string, message = "no", details?: Json) => ({
		type: "error",
		error: { type, message, details },
	});
	const cases: [Reply, string][] = [
		[{ status: 401, json: problem("authentication_error") }, "auth"],
		[{ status: 402, json: problem("billing_error") }, "rate_limit"],
		[{ status: 404, json: problem("not_found_error") }, "unknown"],
		[{ status: 413, json: problem("request_too_large") }, "too_long"],
		[{ status: 429, json: problem("rate_limit_error"), headers: { "retry-after": "30" } }, "rate_limit"],
		[{ status: 529, json: problem("overloaded_error") }, "overloaded"],
		[{ status: 400, json: problem("invalid_request_error", "bad field") }, "bad_request"],
		[{ events: [...answer([], "end_turn").slice(0, 1), problem("overloaded_error")] }, "overloaded"],
	];
	for (const [reply, code] of cases) {
		const { url, seen } = await play(reply);
		const error = await failure(at(url), call([user("hi")]));
		expect([reply.status, error.code]).toEqual([reply.status, code]);
		expect(seen).toHaveLength(1); // the SDK didn't try again by itself
		expect(error.message).not.toContain("sk-test");
		if (reply.headers) expect(error.retryAt!.getTime()).toBeGreaterThan(Date.now() + 25_000);
	}
	const { url } = await play({
		status: 429,
		json: problem("rate_limit_error", "cap", { error_code: "enforced_spend_limit_reached" }),
	});
	expect((await failure(at(url), call([user("hi")]))).retryAt?.getUTCDate()).toBe(1);
	expect((await failure(at("http://127.0.0.1:1"), call([user("hi")]))).code).toBe("unreachable");
});

test("tells too long from other bad requests by counting", async () => {
	const long = [user("word ".repeat(40_000))];
	const refused = {
		status: 400,
		json: { type: "error", error: { type: "invalid_request_error", message: "no" } },
	};
	// The count and the model are asked for at the same time, so one reply answers both.
	const both = (tokens: number) => ({ json: { input_tokens: tokens, id: "m", max_input_tokens: 1000 } });
	expect((await failure(at((await play(refused, both(1001))).url), call(long))).code).toBe("too_long");
	expect((await failure(at((await play(refused, both(999))).url), call(long))).code).toBe("bad_request");
});

test("stops when asked, and counts what was read until then", async () => {
	const { url } = await play({
		events: answer([{ type: "text", text: "One" }], "end_turn").slice(0, 4),
		cut: true,
	});
	const stop = new AbortController();
	const got: AdapterEvent[] = [];
	const error = await (async () => {
		for await (const event of adapter.stream(at(url), call([user("hi")], { signal: stop.signal }))) {
			got.push(event);
			stop.abort();
		}
	})().catch((error) => error);
	expect(got).toEqual([{ type: "text", text: "One" }]);
	expect(error).toMatchObject({ code: "stopped", billed: [{ usage: { input: 20 } }] });
});

test("reports the limits from the headers, also when refused by one", async () => {
	const reset = "2026-12-25T08:00:00Z";
	const headers = Object.fromEntries(
		["requests", "tokens", "input-tokens"].flatMap((name) => [
			[`anthropic-ratelimit-${name}-limit`, "4000"],
			[`anthropic-ratelimit-${name}-remaining`, name === "tokens" ? "0" : "3999"],
			[`anthropic-ratelimit-${name}-reset`, reset],
		]),
	);
	const limits = [
		{ unit: "requests", amount: 4000, left: 3999, reset, span: "minute" },
		{ unit: "tokens", amount: 4000, left: 0, reset, span: "minute" },
	];
	const { url } = await play(
		{ headers, events: answer([{ type: "text", text: "ok" }], "end_turn") },
		{
			headers,
			status: 429,
			json: { type: "error", error: { type: "rate_limit_error", message: "slow down" } },
		},
	);
	expect((await run(at(url), call([user("hi")]))).events[0]).toEqual({ type: "limits", limits });
	const first = await adapter
		.stream(at(url), call([user("hi")]))
		[Symbol.asyncIterator]()
		.next();
	expect(first.value).toEqual({ type: "limits", limits });
});

test("lists models with what they can do, over every page, and never with a key it wasn't given", async () => {
	const model = (id: string, more: Json = {}) => ({
		type: "model",
		id,
		display_name: id.toUpperCase(),
		lifecycle: "active",
		max_input_tokens: 1_000_000,
		max_tokens: 128_000,
		capabilities: { image_input: { supported: true }, thinking: { supported: true } },
		...more,
	});
	const { url, seen } = await play(
		{
			json: {
				data: [model("a"), model("old", { lifecycle: "retired" })],
				has_more: true,
				first_id: "a",
				last_id: "old",
			},
		},
		{ json: { data: [model("b", { capabilities: null })], has_more: false, first_id: "b", last_id: "b" } },
		{ status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid" } } },
	);
	const { signal } = new AbortController();
	expect(await adapter.list(at(url), signal)).toEqual([
		{
			name: "a",
			label: "A",
			context: 1_000_000,
			maxOutput: 128_000,
			images: true,
			tools: true,
			thinking: true,
		},
		{ name: "b", label: "B", context: 1_000_000, maxOutput: 128_000, tools: true },
	]);
	await expect(adapter.list(at(url), signal)).rejects.toMatchObject({ code: "auth" });

	vi.stubEnv("ANTHROPIC_API_KEY", "sk-from-the-machine");
	onTestFinished(() => void vi.unstubAllEnvs());
	const before = seen.length;
	await expect(adapter.list({ ...at(url), key: null }, signal)).rejects.toMatchObject({ code: "auth" });
	expect(seen).toHaveLength(before);
	await adapter.list({ ...at(url), key: null, local: true }, signal).catch(() => {});
	expect(seen.at(-1)!.headers.authorization).toBe("Bearer none");
});
