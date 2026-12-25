// Plays each provider with a small server of our own. The shapes are llama-server's as recorded in the lab, and for the
// others written by hand from their public docs in December 2026: no cloud key was used.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test } from "vitest";
import type { AdapterEvent, Call, ProviderError, Target } from "../../src/server/providers/adapter.ts";
import { readArgs, soften, strict } from "../../src/server/providers/calls.ts";
import { openaiAdapter } from "../../src/server/providers/openai.ts";
import { Thoughts } from "../../src/server/providers/thoughts.ts";
import {
	address,
	type Dialect,
	dialectOf,
	duration,
	Events,
	limitsOf,
	type Waits,
} from "../../src/server/providers/wire.ts";
import type { Message } from "../../src/shared/llm.ts";
import { user } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: a request body, looked at from many sides
type Json = any;
type Seen = { url: string; headers: IncomingMessage["headers"]; body: Json };
type Play = (response: ServerResponse, seen: Seen, count: number) => unknown;
const KEY = "sk-test-1234567890abcdef";

async function serve(
	play: Play,
	options: { dialect?: Dialect; local?: boolean; waits?: Partial<Waits>; key?: string | null } = {},
) {
	const requests: Seen[] = [];
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const chunk of request) text += chunk;
		const seen = { url: request.url!, headers: request.headers, body: text ? JSON.parse(text) : {} };
		requests.push(seen);
		await play(response, seen, requests.length);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	const target: Target = {
		provider: "acme",
		baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		key: options.key === undefined ? KEY : options.key,
		name: "m1",
		local: options.local ?? false,
	};
	const adapter = openaiAdapter({ dialect: () => options.dialect ?? "other", waits: options.waits });
	const run = async (call: Partial<Call> = {}) => {
		const events: AdapterEvent[] = [];
		let error: ProviderError | undefined;
		try {
			for await (const event of adapter.stream(target, {
				messages: [user("hello")],
				signal: new AbortController().signal,
				...call,
			}))
				events.push(event);
		} catch (thrown) {
			error = thrown as ProviderError;
		}
		const done = events.find((event) => event.type === "done");
		const text = events.map((event) => (event.type === "text" ? event.text : "")).join("");
		const thinking = events.map((event) => (event.type === "thinking" ? event.text : "")).join("");
		return { events, error, done: done as Extract<AdapterEvent, { type: "done" }>, text, thinking };
	};
	const list = () => adapter.list(target, new AbortController().signal);
	return { run, list, requests, target, adapter };
}

const json = (response: ServerResponse, status: number, body: unknown, headers = {}) =>
	response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const sse = (response: ServerResponse, chunks: unknown[], end = "data: [DONE]\n\n", headers = {}) => {
	response.writeHead(200, { "content-type": "text/event-stream", ...headers });
	for (const chunk of chunks)
		response.write(typeof chunk === "string" ? chunk : `data: ${JSON.stringify(chunk)}\n\n`);
	response.end(end);
};
const delta = (part: unknown, finish: string | null = null) => ({
	choices: [{ index: 0, delta: part, finish_reason: finish }],
});
const usage = (more = {}) => ({
	choices: [],
	usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, ...more },
});
const tool = { name: "get_weather", description: "The weather", schema: { type: "object", properties: {} } };

test("events survive any cut of the bytes, comments, CRLF and a missing blank line", () => {
	const bytes = new TextEncoder().encode(
		': hello\r\n\r\ndata: {"a":"né 🚂"}\r\n\r\nevent: x\ndata: one\ndata:two\n\n: ping\n\nid: 3\rdata: three\r\rdata: last',
	);
	const wanted = ['{"a":"né 🚂"}', "one\ntwo", "three", "last"];
	for (let size = 1; size <= bytes.length; size++) {
		const events = new Events();
		const got: string[] = [];
		for (let at = 0; at < bytes.length; at += size) got.push(...events.push(bytes.slice(at, at + size)));
		got.push(...events.end());
		expect(got, `pieces of ${size}`).toEqual(wanted);
	}
});

test("thinking in tags is split off at the start only, however it is cut", () => {
	const split = (text: string, size: number) => {
		const thoughts = new Thoughts();
		const out = { text: "", thinking: "" };
		for (let at = 0; at < text.length; at += size)
			for (const piece of thoughts.push(text.slice(at, at + size))) out[piece.type] += piece.text;
		for (const piece of thoughts.end()) out[piece.type] += piece.text;
		return out;
	};
	for (let size = 1; size < 40; size++) {
		expect(split("<think>\na < b </thin k</think>\n\nIt is 4 </think>", size)).toEqual({
			thinking: "a < b </thin k",
			text: "It is 4 </think>",
		});
		expect(split(" <this> isn't, nor is <think>", size)).toEqual({
			thinking: "",
			text: " <this> isn't, nor is <think>",
		});
		expect(split("<think>cut off", size)).toEqual({ thinking: "cut off", text: "" });
		expect(split("<th", size)).toEqual({ thinking: "", text: "<th" });
	}
});

test("streams text and thinking, counts cached tokens apart, and gives the thinking back to the same model", async () => {
	const { run, requests, target, adapter } = await serve((response) =>
		sse(response, [
			delta({ role: "assistant", content: null }),
			delta({ reasoning_content: "Hm" }),
			delta({ reasoning_content: "m." }),
			delta({ content: "Hi" }),
			delta({ content: " there" }),
			delta({}, "stop"),
			usage({ prompt_tokens_details: { cached_tokens: 60 } }),
		]),
	);
	const { text, thinking, done } = await run({ maxOutput: 50 });
	expect([text, thinking, done.stop]).toEqual(["Hi there", "Hmm.", "end"]);
	expect(done.usage).toEqual({ input: 40, output: 20, cacheRead: 60, cacheWrite: 0 });
	expect(requests[0]).toMatchObject({
		url: "/v1/chat/completions",
		headers: { authorization: `Bearer ${KEY}` },
		body: { model: "m1", stream: true, stream_options: { include_usage: true }, max_tokens: 50 },
	});
	await run({ messages: [user("hello"), done.message, user("more")] });
	expect(requests[1]!.body.messages[1]).toEqual({
		role: "assistant",
		content: "Hi there",
		reasoning_content: "Hmm.",
	});
	const signal = new AbortController().signal;
	const messages = [user("hello"), done.message, user("more")];
	for await (const _ of adapter.stream({ ...target, name: "m2" }, { messages, signal }));
	expect(requests[2]!.body.messages[1]).toEqual({ role: "assistant", content: "Hi there" });
});

test("tool calls: in pieces, in parallel, whole, unnumbered, without an id, and unreadable", async () => {
	const call = (index: number | undefined, id: string | undefined, name: string | undefined, args: unknown) =>
		delta({ tool_calls: [{ index, id, function: { name, arguments: args } }] });
	const plays: [unknown[], unknown[]][] = [
		[
			[
				call(0, "a", "get_weather", ""),
				call(1, "b", "get_time", ""),
				call(0, undefined, undefined, '{"city":'),
				call(1, undefined, undefined, '{"zone":"CET"}'),
				call(0, undefined, undefined, '"Oslo"}'),
			],
			[
				["get_weather", { city: "Oslo" }],
				["get_time", { zone: "CET" }],
			],
		],
		// Every call numbered 0, or not at all, each whole.
		[
			[call(0, "a", "x", '{"n":1}'), call(0, "b", "x", '{"n":2}')],
			[
				["x", { n: 1 }],
				["x", { n: 2 }],
			],
		],
		[
			[call(undefined, "a", "x", { n: 1 }), call(undefined, "b", "y", "")],
			[
				["x", { n: 1 }],
				["y", {}],
			],
		],
		// The id and the name in every piece.
		[[call(0, "a", "x", '{"n"'), call(0, "a", "x", ":1}")], [["x", { n: 1 }]]],
		[[call(0, undefined, "x", '"{\\"n\\":1}"')], [["x", { n: 1 }]]],
		[[call(0, "a", "x", '{"n": oops}')], [["x", '{"n": oops}']]],
	];
	const { run } = await serve((response, _, count) =>
		// Ollama and Gemini say "stop" after calls as well.
		sse(response, [...plays[count - 1]![0], delta({}, count % 2 ? "tool_calls" : "stop"), usage()]),
	);
	for (const [, wanted] of plays) {
		const { events, done } = await run({ tools: [tool] });
		const calls = events.filter((event) => event.type === "tool_call");
		expect(calls.map((one) => [one.name, one.args])).toEqual(wanted);
		expect(new Set(calls.map((one) => one.id || "none")).size).toBe(calls.length);
		expect(calls.every((one) => one.id)).toBe(true);
		expect(done.stop).toBe("tool");
		expect(done.message.content).toEqual(calls);
	}
});

test("a call cut off by the output limit is dropped, not run", async () => {
	const { run } = await serve((response) =>
		sse(response, [
			delta({ tool_calls: [{ index: 0, id: "a", function: { name: "x", arguments: '{"n' } }] }),
			delta({}, "length"),
		]),
	);
	const { events, done } = await run();
	expect(events.some((event) => event.type === "tool_call")).toBe(false);
	expect(done.stop).toBe("length");
});

test("what goes back: results, failures, images, and valid JSON for a call that wasn't", async () => {
	const { run, requests } = await serve((response) => sse(response, [delta({ content: "ok" }, "stop")]), {
		local: true,
		key: null,
	});
	const messages: Message[] = [
		{ role: "system", content: [{ type: "text", text: "Be brief." }] },
		{ role: "system", content: [{ type: "text", text: "Be kind." }] },
		{
			role: "user",
			content: [
				{ type: "text", text: "see" },
				{ type: "image", mime: "image/png", data: "QQ==" },
			],
		},
		{ role: "assistant", content: [{ type: "tool_call", id: "a", name: "x", args: '{"n": oops}' }] },
		{ role: "tool", content: [{ type: "tool_result", callId: "a", content: "bad JSON", isError: true }] },
		{ role: "system", content: [{ type: "text", text: "Time is short." }] },
	];
	const { done } = await run({ messages, tools: [tool] });
	expect(requests[0]!.headers.authorization).toBeUndefined();
	expect(requests[0]!.body.messages).toEqual([
		{ role: "system", content: "Be brief.\n\nBe kind." },
		{
			role: "user",
			content: [
				{ type: "text", text: "see" },
				{ type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } },
			],
		},
		{
			role: "assistant",
			content: null,
			tool_calls: [
				{ id: "a", type: "function", function: { name: "x", arguments: '{"unreadable":"{\\"n\\": oops}"}' } },
			],
		},
		{ role: "tool", tool_call_id: "a", content: "Error: bad JSON" },
		{ role: "user", content: "Time is short." },
	]);
	// This server counted nothing.
	expect(done.usage.input).toBeGreaterThan(0);
	expect(done.usage.output).toBe(1);
});

test("Gemini: signatures go back with their calls, calls from elsewhere get the documented stand-in, thinking is counted", async () => {
	const extra = { google: { thought_signature: "c2ln" } };
	const { run, requests } = await serve(
		(response) =>
			sse(response, [
				delta({
					tool_calls: [{ index: 0, id: "a", function: { name: "x", arguments: "{}" }, extra_content: extra }],
				}),
				{ ...delta({}, "stop"), ...{ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 40 } } },
			]),
		{ dialect: "gemini" },
	);
	const { done } = await run({ effort: "max" });
	expect(done.usage).toMatchObject({ input: 10, output: 30 });
	expect(requests[0]!.body.reasoning_effort).toBe("xhigh");
	const foreign: Message = {
		role: "assistant",
		content: [
			{ type: "tool_call", id: "p", name: "x", args: {} },
			{ type: "tool_call", id: "q", name: "x", args: {} },
		],
	};
	await run({ messages: [user("hi"), foreign, done.message] });
	const [, other, own] = requests[1]!.body.messages;
	expect(other.tool_calls.map((one: Json) => one.extra_content?.google.thought_signature)).toEqual([
		"skip_thought_signature_validator",
		undefined,
	]);
	expect(own.tool_calls[0].extra_content).toEqual(extra);
});

test("OpenRouter: comments, thinking blocks put back together, and an error in the middle", async () => {
	const detail = (more: object) =>
		delta({ reasoning_details: [{ type: "reasoning.text", index: 0, ...more }] });
	const { run, requests } = await serve(
		(response, _, count) =>
			sse(response, [
				": OPENROUTER PROCESSING\n\n",
				...(count === 2
					? [
							delta({ content: "Well" }),
							{ error: { code: 502, message: "Provider disconnected" }, ...delta({ content: "" }, "error") },
						]
					: [
							detail({ text: "Let me " }),
							detail({ text: "think." }),
							detail({ signature: "abc" }),
							delta({ content: "Yes" }, "stop"),
						]),
			]),
		{ dialect: "openrouter" },
	);
	const { done } = await run({ effort: "max" });
	expect(requests[0]!.body.reasoning).toEqual({ effort: "max" });
	const broken = await run({ messages: [user("a"), done.message, user("b")] });
	expect(requests[1]!.body.messages[1].reasoning_details).toEqual([
		{ type: "reasoning.text", index: 0, text: "Let me think.", signature: "abc" },
	]);
	expect(broken.text).toBe("Well");
	expect(broken.error).toMatchObject({ code: "overloaded" });
	expect(broken.done).toBeUndefined();
});

test("OpenAI is asked through Responses, and gets its reasoning and remarks back unchanged", async () => {
	const reasoning = {
		type: "reasoning",
		id: "rs_1",
		summary: [{ type: "summary_text", text: "Look." }],
		encrypted_content: "gAAA",
	};
	const call = {
		type: "function_call",
		id: "fc_1",
		call_id: "call_1",
		name: "get_weather",
		arguments: '{"city":"Oslo"}',
		status: "completed",
	};
	const remark = {
		type: "message",
		id: "msg_1",
		role: "assistant",
		phase: "commentary",
		status: "completed",
		content: [{ type: "output_text", text: "Checking." }],
	};
	const { run, requests } = await serve(
		(response) =>
			sse(
				response,
				[
					{ type: "response.created", response: {} },
					{ type: "response.reasoning_summary_part.added", summary_index: 0 },
					{ type: "response.reasoning_summary_text.delta", delta: "Look." },
					{ type: "response.output_item.done", item: reasoning },
					{ type: "response.output_text.delta", delta: "Checking." },
					{ type: "response.output_item.done", item: remark },
					{ type: "response.output_item.done", item: call },
					{
						type: "response.completed",
						response: {
							usage: {
								input_tokens: 100,
								output_tokens: 30,
								input_tokens_details: { cached_tokens: 64, cache_write_tokens: 10 },
							},
						},
					},
				],
				"",
				{
					"x-ratelimit-limit-requests": "60",
					"x-ratelimit-remaining-requests": "59",
					"x-ratelimit-reset-requests": "1s",
				},
			),
		{ dialect: "openai" },
	);
	const { events, done, text, thinking } = await run({
		tools: [tool],
		effort: "low",
		format: { name: "f", schema: { type: "object", properties: {}, additionalProperties: false } },
	});
	expect(requests[0]).toMatchObject({
		url: "/v1/responses",
		body: {
			store: false,
			reasoning: { effort: "low" },
			tools: [{ type: "function", name: "get_weather", strict: false }],
			text: { format: { type: "json_schema", name: "f", strict: true } },
			input: [{ role: "user", content: [{ type: "input_text", text: "hello" }] }],
		},
	});
	expect(events[0]).toMatchObject({
		type: "limits",
		limits: [{ unit: "requests", left: 59, span: "minute" }],
	});
	expect([text, thinking, done.stop]).toEqual(["Checking.", "Look.", "tool"]);
	expect(done.usage).toEqual({ input: 26, output: 30, cacheRead: 64, cacheWrite: 10 });
	const result = { type: "tool_result" as const, callId: "call_1", content: "-3" };
	await run({ messages: [user("hello"), done.message, { role: "tool", content: [result] }] });
	expect(requests[1]!.body.input.slice(1)).toEqual([
		reasoning,
		{ role: "assistant", content: "Checking.", phase: "commentary" },
		{ type: "function_call", call_id: "call_1", name: "get_weather", arguments: '{"city":"Oslo"}' },
		{ type: "function_call_output", call_id: "call_1", output: "-3" },
	]);
});

test("OpenAI: failing and running out of room in the middle", async () => {
	const { run } = await serve(
		(response, _, count) =>
			sse(
				response,
				[
					{ type: "response.output_text.delta", delta: "A" },
					{ type: "response.output_item.done", item: { type: "message", content: [{ text: "A" }] } },
					count === 1
						? {
								type: "response.failed",
								response: { error: { code: "rate_limit_exceeded", message: "Slow." } },
							}
						: {
								type: "response.incomplete",
								response: { incomplete_details: { reason: "max_output_tokens" } },
							},
				],
				"",
			),
		{ dialect: "openai" },
	);
	expect((await run()).error).toMatchObject({ code: "rate_limit" });
	expect((await run()).done).toMatchObject({
		stop: "length",
		message: { content: [{ type: "text", text: "A" }] },
	});
});

test("a refusal says who declined", async () => {
	const { run } = await serve((response) => sse(response, [delta({ refusal: "No." }), delta({}, "stop")]));
	expect(await run()).toMatchObject({ text: "No.", done: { stop: "refusal", note: "acme declined this." } });
});

test("errors get the right code, a time to try again, and never the key", async () => {
	const cases: [number, unknown, Record<string, string>, string][] = [
		[401, { error: { message: `Incorrect API key provided: ${KEY}`, code: "invalid_api_key" } }, {}, "auth"],
		[
			400,
			[{ error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } }],
			{},
			"auth",
		],
		[403, { error: { message: `Key ${KEY} may not` } }, {}, "auth"],
		[
			429,
			{ error: { message: "Rate limit reached", code: "rate_limit_exceeded" } },
			{ "retry-after": "20" },
			"rate_limit",
		],
		[
			429,
			{ error: { message: "No quota", type: "insufficient_quota", code: "credit_balance_exhausted" } },
			{},
			"rate_limit",
		],
		[
			429,
			[
				{
					error: {
						code: 429,
						message: "Quota",
						status: "RESOURCE_EXHAUSTED",
						details: [{ retryDelay: "34s" }],
					},
				},
			],
			{},
			"rate_limit",
		],
		[402, { error: { code: 402, message: "Insufficient credits" } }, {}, "rate_limit"],
		[
			400,
			{
				error: {
					code: 400,
					message:
						"request (6009 tokens) exceeds the available context size (4096 tokens), try increasing it",
					type: "exceed_context_size_error",
				},
			},
			{},
			"too_long",
		],
		[400, { error: { message: "Too long", code: "context_length_exceeded" } }, {}, "too_long"],
		[400, { error: "bad thing" }, {}, "bad_request"],
		[404, { error: { message: 'model "m1" not found, try pulling it first' } }, {}, "unknown"],
		[
			503,
			{ error: { message: "Overloaded", code: "server_is_overloaded" } },
			{ "retry-after-ms": "1500" },
			"overloaded",
		],
		[504, "gateway", {}, "timeout"],
		[302, "", { location: "http://elsewhere.example/" }, "bad_request"],
	];
	const { run } = await serve((response, _, count) => {
		const [status, body, headers] = cases[count - 1]!;
		json(response, status, body, headers);
	});
	for (const [status, , , code] of cases) {
		const { error } = await run();
		expect(error, `${status} ${error?.message}`).toMatchObject({ name: "ProviderError", code });
		expect(error!.message).not.toContain(KEY);
		if (error!.message.includes("Rate limit reached") || error!.message.includes(": Quota"))
			expect(error!.retryAt!.getTime()).toBeGreaterThan(Date.now() + 15e3);
	}
});

test("nothing there, a web page there, or a hang-up in the middle", async () => {
	const { run, adapter, target } = await serve((response, _, count) => {
		if (count === 1) response.writeHead(200, { "content-type": "text/html" }).end("<h1>Router login</h1>");
		else sse(response, [delta({ content: "Half" })], "");
	});
	expect((await run()).error).toMatchObject({ code: "unreachable" });
	const half = await run();
	expect([half.text, half.error?.code]).toEqual(["Half", "unknown"]);
	const away = { ...target, baseUrl: "http://127.0.0.1:9/v1", local: true };
	const signal = new AbortController().signal;
	await expect(adapter.list(away, signal)).rejects.toMatchObject({ code: "unreachable" });
});

test("a refused option is sent again milder, and no more often than it helps", async () => {
	const { run, requests } = await serve(
		(response, { body }) => {
			if (body.reasoning_effort === "xhigh")
				return json(response, 400, {
					error: { message: "Unsupported value: 'xhigh'", param: "reasoning_effort" },
				});
			if (body.max_tokens)
				return json(response, 400, {
					error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." },
				});
			sse(response, [delta({ content: "ok" }, "stop")]);
		},
		{ dialect: "gemini" },
	);
	expect((await run({ effort: "xhigh", maxOutput: 9 })).text).toBe("ok");
	expect(requests.at(-1)!.body).toMatchObject({ reasoning_effort: "high", max_completion_tokens: 9 });
	expect(requests).toHaveLength(3);
	expect(soften({ messages: [] }, "messages are wrong")).toBeNull();
	expect(
		soften({ reasoning: { summary: "auto" } }, "reasoning.summary needs a verified organization"),
	).toEqual({
		reasoning: undefined,
	});
});

test("silence is a timeout, before the first word and after it, and a server that never closes is no problem", async () => {
	const { run } = await serve(
		(response, _, count) => {
			if (count === 1) return;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify(delta({ content: "Hi" }, count === 3 ? "stop" : null))}\n\n`);
		},
		{ waits: { first: 80, gap: 80, tail: 40 } },
	);
	expect((await run()).error).toMatchObject({ code: "timeout" });
	expect(await run()).toMatchObject({ text: "Hi", error: { code: "timeout" } });
	expect(await run()).toMatchObject({ text: "Hi", error: undefined, done: { stop: "end" } });
});

test("a slow reader is not a silent provider", async () => {
	const { adapter, target } = await serve(
		(response) => sse(response, [delta({ content: "a" }), delta({ content: "b" }, "stop")]),
		{ waits: { first: 1000, gap: 30, tail: 30 } },
	);
	let text = "";
	for await (const event of adapter.stream(target, {
		messages: [user("x")],
		signal: new AbortController().signal,
	})) {
		await new Promise((done) => setTimeout(done, 60));
		if (event.type === "text") text += event.text;
	}
	expect(text).toBe("ab");
});

test("waits for a local model that is still loading, but not for a cloud one", async () => {
	const loading = { error: { message: "Loading model", type: "unavailable_error", code: 503 } };
	const play: Play = (response, _, count) =>
		count < 3 ? json(response, 503, loading) : sse(response, [delta({ content: "up" }, "stop")]);
	const home = await serve(play, { local: true, waits: { loading: 500 } });
	expect((await home.run()).text).toBe("up");
	expect((await (await serve(play)).run()).error).toMatchObject({ code: "overloaded" });
});

test("stopping closes the connection, so that the model stops working", async () => {
	let closed: () => void;
	const gone = new Promise<void>((done) => {
		closed = done;
	});
	const { run } = await serve((response) => {
		response.on("close", () => closed());
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify(delta({ content: "Hi" }))}\n\n`);
	});
	const { error, text } = await run({ signal: AbortSignal.timeout(80) });
	expect([text, error?.code]).toEqual(["Hi", "stopped"]);
	await gone;
});

test("takes a whole answer from a server that doesn't stream", async () => {
	const { run } = await serve((response) =>
		json(response, 200, {
			choices: [
				{ message: { role: "assistant", content: "<think>x</think>All at once" }, finish_reason: "stop" },
			],
			usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
		}),
	);
	expect(await run()).toMatchObject({
		text: "All at once",
		thinking: "x",
		done: { usage: { input: 3, output: 4 } },
	});
});

test("limits: per minute or per day, from how fast they fill up", () => {
	const headers = (requests: string[], prefix = "") =>
		new Headers(
			Object.fromEntries(
				["limit", "remaining", "reset"].map((name, at) => [`x-ratelimit-${name}${prefix}`, requests[at]!]),
			),
		);
	expect(limitsOf(headers(["14400", "14370", "2m59.56s"], "-requests"))[0]).toMatchObject({ span: "day" });
	expect(limitsOf(headers(["10000", "9999", "6ms"], "-requests"))[0]).toMatchObject({ span: "minute" });
	expect(limitsOf(headers(["150000", "149984", "6m0s"], "-tokens"))[0]).toMatchObject({ span: "minute" });
	expect(limitsOf(headers(["50", "0", String(Date.now() + 5e6)]))[0]).toMatchObject({ left: 0, span: "day" });
	expect(limitsOf(new Headers())).toEqual([]);
	expect([duration("1h2m"), duration("20ms"), duration("soon")]).toEqual([3720e3, 20, null]);
});

test("small things: addresses, dialects, arguments, strict schemas", () => {
	expect(address("http://127.0.0.1:8080", "/models").href).toBe("http://127.0.0.1:8080/v1/models");
	expect(address("https://openrouter.ai/api/v1/", "/models").href).toBe(
		"https://openrouter.ai/api/v1/models",
	);
	expect(dialectOf({ baseUrl: "https://api.openai.com/v1" })).toBe("openai");
	expect(dialectOf({ baseUrl: "https://api.openai.com.evil.example/v1" })).toBe("other");
	expect([readArgs(""), readArgs("[1]"), readArgs("null")]).toEqual([{}, "[1]", "null"]);
	const open = { type: "object", properties: { a: { type: "string" } }, required: ["a"] };
	expect([strict(open), strict({ ...open, additionalProperties: false })]).toEqual([false, true]);
	expect(strict({ ...open, additionalProperties: false, required: [] })).toBe(false);
});

test("lists what each kind of server says about its models", async () => {
	const servers: { dialect?: Dialect; local?: boolean; paths: Record<string, unknown>; wanted: unknown }[] = [
		{
			dialect: "openai",
			paths: {
				"/v1/models": {
					data: [{ id: "gpt-6.3-astra" }, { id: "text-embedding-3-small" }, { id: "whisper-1" }],
				},
			},
			wanted: [{ name: "gpt-6.3-astra" }],
		},
		{
			dialect: "openrouter",
			paths: {
				"/v1/models": {
					data: [
						{
							id: "a/b",
							name: "A: B",
							context_length: 1000,
							architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
							top_provider: { context_length: 900, max_completion_tokens: 50 },
							supported_parameters: ["tools"],
						},
						{ id: "a/pic", architecture: { output_modalities: ["image"] } },
					],
				},
			},
			wanted: [
				{
					name: "a/b",
					label: "A: B",
					context: 900,
					maxOutput: 50,
					images: true,
					tools: true,
					thinking: false,
				},
			],
		},
		{
			dialect: "gemini",
			paths: {
				"/v1/models?pageSize=1000": {
					models: [
						{
							name: "models/gemini-9",
							displayName: "Gemini 9",
							inputTokenLimit: 100,
							outputTokenLimit: 10,
							supportedGenerationMethods: ["generateContent"],
							thinking: true,
						},
						{ name: "models/embedding-1", supportedGenerationMethods: ["embedContent"] },
					],
				},
			},
			wanted: [{ name: "gemini-9", label: "Gemini 9", context: 100, maxOutput: 10, thinking: true }],
		},
		{
			local: true,
			paths: {
				"/v1/models": { data: null },
				"/api/tags": {
					models: [{ name: "q:8b" }, { name: "big:cloud", remote_host: "https://ollama.com:443" }],
				},
				"/api/ps": { models: [{ name: "q:8b", context_length: 32768 }] },
				"/api/show": {
					capabilities: ["completion", "tools", "thinking"],
					model_info: { "qwen3.context_length": 40960 },
				},
			},
			wanted: [{ name: "q:8b", context: 32768, images: false, tools: true, thinking: true }],
		},
		{
			local: true,
			paths: {
				"/v1/models": { data: [{ id: "g", owned_by: "organization_owner" }] },
				"/api/v1/models": {
					models: [
						{
							type: "llm",
							key: "g",
							display_name: "G",
							max_context_length: 9000,
							loaded_instances: [{ config: { context_length: 4096 } }],
							capabilities: { vision: true, trained_for_tool_use: true },
						},
						{ type: "embedding", key: "e" },
					],
				},
			},
			wanted: [{ name: "g", label: "G", context: 4096, images: true, tools: true, thinking: false }],
		},
		{
			local: true,
			paths: { "/v1/models": { data: [{ id: "Qwen/Qwen3", owned_by: "vllm", max_model_len: 8000 }] } },
			wanted: [{ name: "Qwen/Qwen3", context: 8000 }],
		},
	];
	for (const { dialect, local, paths, wanted } of servers) {
		const { list, requests } = await serve(
			(response, { url }) => json(response, paths[url] ? 200 : 404, paths[url] ?? { error: "no" }),
			{ dialect, local },
		);
		expect(await list()).toEqual(wanted);
		if (dialect === "gemini") expect(requests[0]!.headers).toMatchObject({ "x-goog-api-key": KEY });
	}
	const refused = await serve((response) => json(response, 401, { error: { message: "no" } }));
	await expect(refused.list()).rejects.toMatchObject({ code: "auth" });
});
