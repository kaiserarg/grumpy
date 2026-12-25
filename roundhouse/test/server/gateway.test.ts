// The hub's /v1 over real HTTP, asked by OpenAI's and Anthropic's own packages.
// What the providers behind it say is written by hand from their public docs, not recorded.
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import OpenAI from "openai";
import { expect, onTestFinished, test, vi } from "vitest";
import { app } from "../../src/server/app.ts";
import { gateway } from "../../src/server/gateway/index.ts";
import { addApp, apps, callerOf, changeApp, removeApp, renewKey } from "../../src/server/gateway/keys.ts";
import type { AdapterEvent } from "../../src/server/providers/adapter.ts";
import { anthropicAdapter } from "../../src/server/providers/anthropic.ts";
import { openaiAdapter } from "../../src/server/providers/openai.ts";
import { NewApp } from "../../src/shared/apps.ts";
import { addModel, testApp, testHub } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are picked apart in the assertions
type Json = any;

const listen = async (server: ReturnType<typeof createServer>) => {
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	return (server.address() as AddressInfo).port;
};

async function start(options: Parameters<typeof testHub>[0] & { quiet?: number; as?: Json } = {}) {
	const { hub, calls } = testHub(options);
	addModel(hub, "cloud/big", { tier: 3, images: true });
	const { key, app: made } = addApp(hub, NewApp.parse({ name: "Test", ...options.as }));
	const root = options.quiet ? new Hono().route("/v1", gateway(hub, { quiet: options.quiet })) : app(hub);
	const server = serve({ fetch: root.fetch, port: 0, hostname: "127.0.0.1" }) as ReturnType<
		typeof createServer
	>;
	if (!server.listening) await new Promise((ready) => server.once("listening", ready));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const openai = new OpenAI({ apiKey: key, baseURL: `${url}/v1`, maxRetries: 0 });
	const claude = new Anthropic({ apiKey: null, authToken: key, baseURL: url, maxRetries: 0 });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		fetch(`${url}/v1${path}`, {
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const ledger = () =>
		hub.db.all<{
			model: string;
			who_type: string;
			who_id: string;
			status: string;
			input: number;
			output: number;
		}>("SELECT * FROM ledger ORDER BY id");
	return { hub, calls, url, key, id: made.id, openai, claude, post, ledger };
}

/** A provider on this machine that the real adapters talk to. */
async function provider(
	hub: Awaited<ReturnType<typeof start>>["hub"],
	protocol: "anthropic" | "openai",
	play: (response: ServerResponse, body: Json, headers: IncomingHttpHeaders, path: string) => unknown,
	dialect: "openai" | "other" = "other",
) {
	const seen: { path: string; headers: IncomingHttpHeaders; body: Json }[] = [];
	const port = await listen(
		createServer(async (request, response) => {
			let text = "";
			for await (const chunk of request) text += chunk;
			const body = text ? JSON.parse(text) : {}; // after a refused key, the hub checks the provider
			seen.push({ path: request.url!, headers: request.headers, body });
			await play(response, body, request.headers, request.url!);
		}),
	);
	hub.adapters.anthropic = anthropicAdapter(() => true);
	hub.adapters.openai = openaiAdapter({ dialect: () => dialect });
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, local, needs_key, key_sealed) VALUES ('real', 'Real', ?, ?, 0, 1, ?)",
		protocol,
		`http://127.0.0.1:${port}${protocol === "openai" ? "/v1" : ""}`,
		hub.secrets.seal("sk-provider-secret", "provider:real"),
	);
	addModel(hub, "real/claude-opus-5-6");
	return seen;
}
const sse = (response: ServerResponse, events: Json[], named = true) => {
	response.writeHead(200, { "content-type": "text/event-stream" });
	for (const one of events)
		response.write(
			`${named && one.type ? `event: ${one.type}\n` : ""}data: ${typeof one === "string" ? one : JSON.stringify(one)}\n\n`,
		);
	response.end();
};

const tool = {
	name: "weather",
	description: "The weather",
	schema: { type: "object", properties: { city: { type: "string" } } },
};
const chatTool = {
	type: "function" as const,
	function: { name: tool.name, description: tool.description, parameters: tool.schema },
};

test("keys: shown once, kept as a hash, and gone when renewed or removed", async () => {
	const { hub } = testHub();
	const { app: made, key } = addApp(
		hub,
		NewApp.parse({ name: "Editor", mode: "thrifty", private: true, limit: { amount: 5, span: "day" } }),
	);
	expect(key).toMatch(/^rh-.{32}$/);
	expect(JSON.stringify([hub.db.all("SELECT * FROM apps"), apps(hub)])).not.toContain(key);
	expect(made).toMatchObject({
		hint: key.slice(-4),
		mode: "thrifty",
		private: true,
		limit: { amount: 5, used: 0 },
	});
	expect(callerOf(hub, key)).toEqual({ id: made.id, name: "Editor", private: true, projects: false });
	expect(callerOf(hub, `${key.slice(0, -1)}!`)).toBeUndefined();
	expect(apps(hub)[0]!.usedAt).not.toBeNull();

	const again = renewKey(hub, made.id)!;
	expect(callerOf(hub, key)).toBeUndefined();
	expect(callerOf(hub, again.key)?.id).toBe(made.id);
	expect(changeApp(hub, made.id, { limit: { amount: 9, span: "week" } })?.limit).toMatchObject({ amount: 9 });
	expect(changeApp(hub, made.id, { limit: null })?.limit).toBeNull();
	changeApp(hub, made.id, { limit: { amount: 9, span: "week" } });
	expect(removeApp(hub, made.id)).toBe(true);
	expect(callerOf(hub, again.key)).toBeUndefined();
	expect(hub.db.all("SELECT * FROM quotas")).toEqual([]);
});

test("only an app's key opens /v1: not the page's cookie, and not from another site", async () => {
	const { call, hub } = await testApp();
	expect((await call("/api/apps")).status).toBe(200);
	const refused = await call("/v1/models");
	expect(refused.status).toBe(401);
	expect(await refused.json()).toMatchObject({ error: { code: "invalid_api_key" } });
	const { key } = addApp(hub, NewApp.parse({ name: "x" }));
	const headers = { authorization: `Bearer ${key}` };
	const good = await call("/v1/models", { headers });
	expect(good.status).toBe(200);
	expect(good.headers.get("access-control-allow-origin")).toBeNull();
	expect((await call("/v1/models", { headers: { ...headers, origin: "https://evil.example" } })).status).toBe(
		403,
	);
	expect((await call("/v1/models", { headers: { "x-api-key": key } })).status).toBe(200);
	const claude = await call("/v1/messages", { json: {}, headers: { "x-api-key": "wrong" } });
	expect([claude.status, await claude.json()]).toMatchObject([
		401,
		{ error: { type: "authentication_error" } },
	]);
});

test("chat completions with OpenAI's package: whole, streamed, tools, usage, and the ledger", async () => {
	const { openai, calls, ledger, id } = await start();
	const { data, response } = await openai.chat.completions
		.create({
			model: "auto",
			messages: [
				{ role: "developer", content: "Be brief." },
				{ role: "user", content: "hello" },
			],
			temperature: 0.2,
		})
		.withResponse();
	expect(data.choices[0]).toMatchObject({ message: { content: "big heard: hello" }, finish_reason: "stop" });
	expect(data.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
	expect(response.headers.get("x-roundhouse-model")).toBe("cloud/big");
	expect(response.headers.get("x-roundhouse-why")).toBeTruthy();
	expect(response.headers.get("x-roundhouse-ignored")).toBe("temperature");
	expect(calls[0]!.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "Be brief." }] });

	const stream = openai.chat.completions.stream({
		model: "big",
		messages: [{ role: "user", content: 'call:weather {"city":"Bern"}' }],
		tools: [chatTool],
		stream_options: { include_usage: true },
	});
	const final = await stream.finalChatCompletion();
	expect(final.choices[0]!.finish_reason).toBe("tool_calls");
	const [made] = final.choices[0]!.message.tool_calls!;
	expect(made).toMatchObject({ id: "call_1", function: { name: "weather", arguments: '{"city":"Bern"}' } });
	expect(final.usage?.total_tokens).toBe(15);

	await openai.chat.completions.create({
		model: "cloud/big",
		messages: [
			{ role: "user", content: "x" },
			final.choices[0]!.message,
			{ role: "tool", tool_call_id: "call_1", content: "Rain" },
			{
				role: "user",
				content: [
					{ type: "text", text: "look" },
					{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
				],
			},
		],
	});
	expect(calls[2]!.messages.slice(1)).toEqual([
		{
			role: "assistant",
			content: [{ type: "tool_call", id: "call_1", name: "weather", args: { city: "Bern" } }],
		},
		{ role: "tool", content: [{ type: "tool_result", callId: "call_1", content: "Rain" }] },
		{
			role: "user",
			content: [
				{ type: "text", text: "look" },
				{ type: "image", mime: "image/png", data: "AAAA" },
			],
		},
	]);
	expect(ledger()).toHaveLength(3);
	expect(ledger()[0]).toMatchObject({ who_type: "app", who_id: id, model: "cloud/big", status: "ok" });
});

test("structured output and a tool that must be called reach the model in its own terms", async () => {
	const { openai, claude, calls } = await start();
	const schema = { type: "object", properties: { n: { type: "number" } } };
	await openai.chat.completions.create({
		model: "auto",
		messages: [{ role: "user", content: "x" }],
		response_format: { type: "json_schema", json_schema: { name: "it", schema } },
		max_completion_tokens: 50,
		reasoning_effort: "high",
	});
	expect(calls[0]).toMatchObject({ format: { name: "it", schema }, maxOutput: 50, effort: "high" });
	await claude.beta.messages.create({
		model: "auto",
		max_tokens: 10,
		messages: [{ role: "user", content: "x" }],
		tools: ["a", "b"].map((name) => ({ name, input_schema: { type: "object" as const } })),
		tool_choice: { type: "tool", name: "b" },
	});
	expect(calls[1]!.tools?.map(({ name }) => name)).toEqual(["b"]);
	expect(calls[1]!.messages.at(-1)).toMatchObject({ role: "system" });
});

test("messages with Anthropic's package: thinking, text, a call, and signed thinking that finds its way back", async () => {
	const opaque = { provider: "cloud", model: "big", block: { secret: "signature" } };
	const call = { type: "tool_call" as const, id: "toolu_1", name: "weather", args: { city: "Bern" } };
	const script = (): AdapterEvent[] => [
		{ type: "thinking", text: "Hm." },
		{ type: "text", text: "Looking." },
		call,
		{
			type: "done",
			stop: "tool",
			usage: { input: 7, output: 3, cacheRead: 100, cacheWrite: 2 },
			message: {
				role: "assistant",
				content: [{ type: "thinking", text: "Hm.", opaque }, { type: "text", text: "Looking." }, call],
			},
		},
	];
	const { claude, calls } = await start({ script });
	const asked = {
		model: "auto",
		max_tokens: 100,
		thinking: { type: "adaptive" as const, display: "summarized" as const },
		system: [
			{ type: "text" as const, text: "x-anthropic-billing-header: cc_version=1" },
			{ type: "text" as const, text: "Be kind." },
		],
		tools: [{ name: "weather", input_schema: { type: "object" as const } }],
	};
	const question = { role: "user" as const, content: "Bern?" };
	const first = await claude.beta.messages.stream({ ...asked, messages: [question] }).finalMessage();
	expect(first.content).toEqual([
		{ type: "thinking", thinking: "Hm.", signature: "roundhouse" },
		{ type: "text", text: "Looking." },
		{ type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Bern" } },
	]);
	expect(first).toMatchObject({
		model: "cloud/big",
		stop_reason: "tool_use",
		usage: {
			input_tokens: 7,
			output_tokens: 3,
			cache_read_input_tokens: 100,
			cache_creation_input_tokens: 2,
		},
	});
	expect(calls[0]!.messages[0]!.content).toEqual([{ type: "text", text: "Be kind." }]);

	const whole = await claude.beta.messages.create({
		...asked,
		messages: [
			question,
			{ role: "assistant", content: first.content as Json },
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_1",
						content: [{ type: "text", text: "Rain" }],
						is_error: true,
					},
				],
			},
		],
	});
	expect(whole.content).toEqual(first.content);
	expect(calls[1]!.messages.slice(2)).toEqual([
		{
			role: "assistant",
			content: [{ type: "thinking", text: "Hm.", opaque }, { type: "text", text: "Looking." }, call],
		},
		{ role: "tool", content: [{ type: "tool_result", callId: "toolu_1", content: "Rain", isError: true }] },
	]);
	expect(calls[1]!.thread).toBe(calls[0]!.thread);
});

test("responses with OpenAI's package: text, function, namespace and free-form tools, there and back", async () => {
	const script = (_: unknown, name: string): AdapterEvent[] | undefined => {
		const one = (id: string, tool: string, args: unknown) => ({
			type: "tool_call" as const,
			id,
			name: tool,
			args,
		});
		const content = [
			{ type: "text" as const, text: "On it." },
			one("c1", "weather", { city: "Bern" }),
			one("c2", "patch", { input: "*** Begin" }),
			one("c3", "mail__send", {}),
		];
		if (name !== "big") return;
		return [
			...content,
			{
				type: "done",
				stop: "tool",
				usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 },
				message: { role: "assistant", content },
			},
		];
	};
	const { openai, calls } = await start({ script });
	const tools: Json = [
		{ type: "function", name: "weather", parameters: tool.schema, strict: false },
		{
			type: "custom",
			name: "patch",
			description: "Edits",
			format: { type: "grammar", syntax: "lark", definition: "start: X" },
		},
		{
			type: "namespace",
			name: "mail",
			description: "Mail",
			tools: [{ type: "function", name: "send", parameters: null }],
		},
		{ type: "web_search" },
	];
	const kinds: string[] = [];
	const stream = openai.responses.stream({
		model: "auto",
		instructions: "Hi",
		input: "go",
		tools,
		store: false,
	});
	for await (const one of stream) kinds.push(one.type);
	const final = await stream.finalResponse();
	expect(kinds[0]).toBe("response.created");
	expect(kinds.at(-1)).toBe("response.completed");
	expect(final.output_text).toBe("On it.");
	expect(final.output.slice(1)).toMatchObject([
		{ type: "function_call", call_id: "c1", name: "weather", arguments: '{"city":"Bern"}' },
		{ type: "custom_tool_call", call_id: "c2", name: "patch", input: "*** Begin" },
		{ type: "function_call", call_id: "c3", name: "send", namespace: "mail" },
	]);
	expect(final.usage).toMatchObject({
		input_tokens: 4,
		input_tokens_details: { cached_tokens: 3 },
		total_tokens: 6,
	});
	expect(calls[0]!.tools!.map(({ name }) => name)).toEqual(["weather", "patch", "mail__send"]);
	expect(calls[0]!.tools![1]!.description).toContain("start: X");

	const whole = await openai.responses.create({
		model: "auto",
		tools,
		input: [
			{ role: "user", content: "go" },
			...(final.output as Json[]),
			{ type: "function_call_output", call_id: "c1", output: "Rain" },
			{ type: "custom_tool_call_output", call_id: "c2", output: "Done" },
		],
	});
	expect(whole.output_text).toBe("On it.");
	expect(calls[1]!.messages.slice(1)).toMatchObject([
		{
			role: "assistant",
			content: [
				{ text: "On it." },
				{ id: "c1" },
				{ id: "c2", args: { input: "*** Begin" } },
				{ id: "c3", name: "mail__send" },
			],
		},
		{ role: "tool", content: [{ callId: "c1", content: "Rain" }, { callId: "c2" }] },
	]);
});

test("a named Claude gets the request untouched, and its answer comes back untouched and counted", async () => {
	const { hub, url, key, claude, ledger, id } = await start();
	const events = [
		{
			type: "message_start",
			message: {
				id: "msg_up",
				type: "message",
				role: "assistant",
				model: "claude-opus-5-6",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				new_field: 1,
				usage: {
					input_tokens: 5,
					output_tokens: 1,
					cache_read_input_tokens: 40,
					cache_creation_input_tokens: 3,
				},
			},
		},
		{ type: "ping" },
		{
			type: "content_block_start",
			index: 0,
			content_block: { type: "thinking", thinking: "", signature: "" },
		},
		{ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "real" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "something_new", data: "é\u2028" },
		{
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 12 },
		},
		{ type: "message_stop" },
	];
	const seen = await provider(hub, "anthropic", (response) => sse(response, events));
	const body = {
		model: "claude-opus-5-6[1m]",
		max_tokens: 100,
		stream: true,
		unknown_field: { deep: [1, null] },
		system: [{ type: "text", text: "s", cache_control: { type: "ephemeral", ttl: "1h" } }],
		tools: [{ type: "web_search_20260318", name: "web_search" }],
		messages: [
			{ role: "user", content: "hi" },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "", signature: "from-claude" },
					{ type: "thinking", thinking: "ours", signature: "roundhouse" },
					{ type: "text", text: "yo" },
				],
			},
			{
				role: "user",
				content: [{ type: "document", source: { type: "url", url: "https://example.com/a.pdf" } }],
			},
		],
	};
	const response = await fetch(`${url}/v1/messages?beta=true`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${key}`,
			"content-type": "application/json",
			"anthropic-version": "2023-06-01",
			"anthropic-beta": "one-2026-01-01,two-2026-01-01",
			"x-claude-code-session-id": "s1",
		},
		body: JSON.stringify(body),
	});
	expect(await response.text()).toBe(
		events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(""),
	);
	expect(response.headers.get("x-roundhouse-model")).toBe("real/claude-opus-5-6");
	const kept = structuredClone(body) as Json;
	kept.model = "claude-opus-5-6";
	kept.messages[1].content.splice(1, 1);
	expect(seen[0]!.body).toEqual(kept);
	expect(seen[0]!.path).toBe("/v1/messages?beta=true");
	expect(seen[0]!.headers).toMatchObject({
		"anthropic-version": "2023-06-01",
		"anthropic-beta": "one-2026-01-01,two-2026-01-01",
		authorization: "Bearer sk-provider-secret",
	});
	expect(JSON.stringify(seen[0]!.headers)).not.toContain(key);
	expect(ledger()).toMatchObject([
		{ who_id: id, status: "ok", input: 5, output: 12, cache_read: 40, cache_write: 3 },
	]);
	// The id its log will have, so that it isn't counted again from there.
	const sent = events.find((one) => one.type === "message_start") as Json;
	expect(hub.db.get("SELECT answer FROM ledger")).toEqual({ answer: sent.message.id });
	// The same request to a model that isn't Claude would lose the document, so it is refused, not quietly cut.
	const lost = await claude.beta.messages
		.create({ ...(body as Json), tools: [], stream: false, model: "big" })
		.catch((error) => error);
	expect([lost.status, lost.message]).toEqual([400, expect.stringContaining("document")]);
});

test("a named Claude, not streamed; its refusals in its own words; and its own token count", async () => {
	const { hub, claude, ledger, url, key } = await start();
	const answer = {
		id: "msg_up",
		type: "message",
		role: "assistant",
		content: [{ type: "text", text: "Hi" }],
		stop_reason: "end_turn",
		usage: { input_tokens: 5, output_tokens: 2 },
		extra: true,
	};
	const error = {
		type: "error",
		error: { type: "invalid_request_error", message: "messages.1: odd", details: { a: 1 } },
		request_id: "req_1",
	};
	let mode = "ok";
	const seen = await provider(hub, "anthropic", (response, body, _headers, path) => {
		const json = (status: number, value: Json, headers = {}) =>
			response
				.writeHead(status, { "content-type": "application/json", ...headers })
				.end(JSON.stringify(value));
		if (path.includes("count_tokens"))
			return body.messages.length ? json(200, { input_tokens: 77 }) : json(400, error);
		if (mode === "ok") return json(200, answer);
		if (mode === "bad") return json(400, error);
		if (mode === "busy")
			return json(
				429,
				{ type: "error", error: { type: "rate_limit_error", message: "Slow" } },
				{ "retry-after": "7" },
			);
		if (mode === "key")
			return json(401, {
				type: "error",
				error: { type: "authentication_error", message: "invalid x-api-key" },
			});
		sse(response, [
			{ type: "message_start", message: { ...answer, content: [], stop_reason: null } },
			{ type: "error", error: { type: "overloaded_error", message: "Busy" } },
		]);
	});
	const ask = (more: Json = {}) =>
		claude.beta.messages.create({
			model: "claude-opus-5-6",
			max_tokens: 9,
			messages: [{ role: "user", content: "x" }],
			...more,
		});
	expect(await ask()).toMatchObject({ id: "msg_up", extra: true });
	expect(ledger()[0]).toMatchObject({ input: 5, output: 2 });

	mode = "bad";
	const bad = await ask().catch((problem) => problem);
	expect([bad.status, bad.error]).toEqual([400, error]);
	mode = "busy";
	const busy = await ask().catch((problem) => problem);
	expect([busy.status, busy.headers.get("retry-after")]).toEqual([429, "7"]);
	mode = "key";
	const wrong = await ask().catch((problem) => problem);
	expect(wrong.status).toBe(403); // its own key is fine
	expect(wrong.message).not.toContain("x-api-key");
	mode = "cut";
	const cut = await fetch(`${url}/v1/messages`, {
		method: "POST",
		headers: { "x-api-key": key, "content-type": "application/json" },
		body: JSON.stringify({
			model: "claude-opus-5-6",
			max_tokens: 9,
			stream: true,
			messages: [{ role: "user", content: "x" }],
		}),
	});
	expect((await cut.text()).trim().split("\n").slice(-2)).toEqual([
		"event: error",
		'data: {"type":"error","error":{"type":"overloaded_error","message":"Busy"}}',
	]);
	expect(ledger().at(-1)).toMatchObject({ status: "error", input: 5 });

	const count = (model: string, messages: Json[]) => claude.beta.messages.countTokens({ model, messages });
	expect((await count("claude-opus-5-6", [{ role: "user", content: "x" }])).input_tokens).toBe(77);
	expect(seen.at(-1)!.body).toEqual({ model: "claude-opus-5-6", messages: [{ role: "user", content: "x" }] });
	expect((await count("claude-opus-5-6", []).catch((problem) => problem)).error).toEqual(error);
	expect((await count("big", [{ role: "user", content: "x".repeat(400) }])).input_tokens).toBe(100);
});

test("a key in a request that would go on as it is: it is translated instead, and the key stays here", async () => {
	const { hub, claude, post } = await start();
	const secret = `sk-ant-${"a1B2".repeat(8)}`;
	const seen = await provider(hub, "anthropic", (response, body) => {
		const said = JSON.stringify(body.messages).match(/RH_SECRET_[0-9a-f]{12}|sk-ant-\w+/)?.[0] ?? "nothing";
		const usage = { input_tokens: 5, output_tokens: 2 };
		if (!body.stream) return response.writeHead(200).end(JSON.stringify({ input_tokens: 77 }));
		sse(response, [
			{ type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], usage } },
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			{
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: `it is ${said.slice(0, 15)}` },
			},
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: said.slice(15) } },
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
			{ type: "message_stop" },
		]);
	});
	const model = "real/claude-opus-5-6";
	const messages = [{ role: "user" as const, content: `my key is ${secret}` }];
	const answer = await claude.messages.stream({ model, max_tokens: 100, messages }).finalMessage();
	expect(answer.content).toMatchObject([{ type: "text", text: `it is ${secret}` }]);
	await claude.messages.countTokens({ model, messages });
	expect(seen).toHaveLength(1);

	// What the hub can't translate can't be cleaned, also when the key is in the part it can't read.
	const document = {
		type: "document",
		source: { type: "base64", media_type: "application/pdf", data: "eA==" },
		context: secret,
	};
	const refused = await post("/messages", {
		model,
		max_tokens: 100,
		messages: [{ role: "user", content: [document] }],
	});
	expect([refused.status, ((await refused.json()) as Json).error.message]).toEqual([
		400,
		expect.stringContaining("There is a key or a password in this (Anthropic key)"),
	]);
	expect(JSON.stringify(seen)).not.toContain(secret);

	hub.db.set("secrets", "warn");
	await claude.messages.stream({ model, max_tokens: 100, messages }).finalMessage();
	expect(seen.at(-1)!.body.messages).toEqual(messages);
});

test("a named model that speaks chat completions gets the request as it is; usage is asked for and taken out again", async () => {
	const { hub, url, key, ledger, openai } = await start();
	const chunk = (more: Json) => ({ id: "up", object: "chat.completion.chunk", odd: 1, choices: [], ...more });
	const seen = await provider(hub, "openai", (response, body) =>
		body.messages[0].content === "bad"
			? response
					.writeHead(400, { "content-type": "application/json" })
					.end('{"error":{"message":"no such seed","code":"odd"}}')
			: sse(response, [
					chunk({
						choices: [{ index: 0, delta: { role: "assistant", content: "Hi" }, finish_reason: null }],
					}),
					chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
					chunk({
						usage: {
							prompt_tokens: 9,
							completion_tokens: 4,
							total_tokens: 13,
							prompt_tokens_details: { cached_tokens: 3 },
						},
					}),
					"[DONE]",
				]),
	);
	const ask = (content: string, more = {}) =>
		fetch(`${url}/v1/chat/completions`, {
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body: JSON.stringify({
				model: "real/claude-opus-5-6",
				stream: true,
				seed: 4,
				stop: ["\n"],
				messages: [{ role: "user", content }],
				...more,
			}),
		});
	const plain = await (await ask("x")).text();
	expect(plain).not.toContain("prompt_tokens");
	expect(plain.endsWith("data: [DONE]\n\n")).toBe(true);
	expect(seen[0]!.path).toBe("/v1/chat/completions");
	expect(seen[0]!.body).toEqual({
		model: "claude-opus-5-6",
		stream: true,
		seed: 4,
		stop: ["\n"],
		messages: [{ role: "user", content: "x" }],
		stream_options: { include_usage: true },
	});
	expect(await (await ask("x", { stream_options: { include_usage: true } })).text()).toContain(
		"prompt_tokens",
	);
	expect(ledger()).toMatchObject([{ input: 6, output: 4, cache_read: 3 }, { input: 6 }]);
	const bad = await ask("bad");
	expect([bad.status, await bad.text()]).toEqual([400, '{"error":{"message":"no such seed","code":"odd"}}']);
	// It has no /responses, so there the request is translated.
	expect((await openai.responses.create({ model: "claude-opus-5-6", input: "x" })).output_text).toBe("Hi");
	expect(seen.at(-1)!.path).toBe("/v1/chat/completions");
});

test("OpenAI's own models get a responses request as it is, without items the hub made up", async () => {
	const { hub, url, key, ledger } = await start();
	const events = [
		{ type: "response.created", response: { id: "r" }, sequence_number: 0 },
		{ type: "response.output_text.delta", delta: "Hi", sequence_number: 1 },
		{
			type: "response.completed",
			response: {
				id: "r",
				status: "completed",
				usage: { input_tokens: 9, output_tokens: 4, input_tokens_details: { cached_tokens: 5 } },
			},
			sequence_number: 2,
		},
	];
	const seen = await provider(
		hub,
		"openai",
		(response, body) =>
			sse(
				response,
				body.input === "fail"
					? [
							events[0],
							{ type: "response.failed", response: { error: { code: "server_error", message: "Oh" } } },
						]
					: events,
			),
		"openai",
	);
	const ask = async (input: Json) =>
		(
			await fetch(`${url}/v1/responses`, {
				method: "POST",
				headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: "claude-opus-5-6",
					stream: true,
					include: ["reasoning.encrypted_content"],
					previous_response_id: "r0",
					input,
				}),
			})
		).text();
	const said = await ask([
		{ type: "reasoning", id: "rs_real", encrypted_content: "e", summary: [] },
		{ type: "reasoning", id: "rs_roundhouse_1", summary: [] },
		{ type: "function_call", id: "fc_roundhouse_1", call_id: "c", name: "f", arguments: "{}" },
	]);
	expect(said).toBe(events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(""));
	expect(seen[0]!.body).toMatchObject({
		previous_response_id: "r0",
		include: ["reasoning.encrypted_content"],
	});
	expect(seen[0]!.body.input).toEqual([
		{ type: "reasoning", id: "rs_real", encrypted_content: "e", summary: [] },
		{ type: "function_call", call_id: "c", name: "f", arguments: "{}" },
	]);
	expect(await ask("fail")).toContain("event: response.failed\n");
	expect(ledger()).toMatchObject([{ status: "ok", input: 4, output: 4, cache_read: 5 }, { status: "error" }]);
});

test("which model a name means", async () => {
	const { hub, openai, claude, calls } = await start();
	addModel(hub, "home/llama");
	addModel(hub, "cloud/off", { enabled: false });
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, local, needs_key) VALUES ('hub2', 'Hub', 'openai', 'http://127.0.0.1:1', 0, 0)",
	);
	addModel(hub, "hub2/x", { name: "deepseek/deepseek-v4", id: "hub2/deepseek/deepseek-v4" });
	const ask = async (model: string) => {
		const { response } = await openai.chat.completions
			.create({ model, messages: [{ role: "user", content: "x" }] })
			.withResponse();
		return response.headers.get("x-roundhouse-model");
	};
	expect(await ask("home/llama")).toBe("home/llama");
	expect(await ask("llama")).toBe("home/llama");
	expect(await ask("deepseek-v4-20260101")).toBe("hub2/deepseek/deepseek-v4");
	await ask("auto:thrifty");
	expect(hub.db.get<{ mode: string }>("SELECT mode FROM ledger ORDER BY id DESC")?.mode).toBe("thrifty");
	for (const [name, words] of [
		["nope", "no model"],
		["cloud/off", "turned off"],
		["auto:fast", "auto:thrifty"],
	] as const) {
		const error = await ask(name).catch((problem) => problem);
		expect([error.status, error.code, error.message]).toEqual([
			404,
			"model_not_found",
			expect.stringContaining(words),
		]);
	}
	const ids: string[] = [];
	for await (const model of openai.models.list()) ids.push(model.id);
	expect(ids).toEqual([
		"auto",
		"auto:best",
		"auto:thrifty",
		"auto:local",
		"cloud/big",
		"home/llama",
		"hub2/deepseek/deepseek-v4",
	]);
	const theirs: string[] = [];
	for await (const model of claude.models.list({ limit: 1000 })) theirs.push(model.display_name);
	expect(theirs).toHaveLength(7);
	expect((await openai.models.retrieve("cloud/big")).id).toBe("cloud/big");
	expect(calls).toHaveLength(4);
});

test("an app kept to this machine never reaches the cloud, whatever it asks for", async () => {
	const { hub, openai, calls } = await start({ as: { private: true } });
	const ask = (model: string) =>
		openai.chat.completions.create({ model, messages: [{ role: "user", content: "x" }] });
	expect((await ask("cloud/big").catch((error) => error)).message).toContain("isn't on this machine");
	expect((await ask("auto:best").catch((error) => error)).status).toBe(400);
	addModel(hub, "home/llama", { tier: 1 });
	await ask("auto:best");
	expect(calls.map(({ provider }) => provider)).toEqual(["home"]);
	expect((await openai.models.list()).data.map(({ id }) => id)).not.toContain("cloud/big");
});

test("a used-up limit is a 429 that says when, and not to try again", async () => {
	const { openai, claude } = await start({ as: { limit: { amount: 0.000001, span: "day" } } });
	const error = await openai.chat.completions
		.create({ model: "big", messages: [{ role: "user", content: "x" }] })
		.catch((problem) => problem);
	expect([error.status, error.code, error.headers.get("x-should-retry")]).toEqual([
		429,
		"insufficient_quota",
		"false",
	]);
	expect(error.message).toContain("$");
	const other = await claude.beta.messages
		.create({ model: "big", max_tokens: 5, messages: [{ role: "user", content: "x" }] })
		.catch((problem) => problem);
	expect([other.status, other.type]).toEqual([429, "rate_limit_error"]);
});

test("each kind of failure in each protocol's own shape", async () => {
	const { hub, post } = await start();
	addModel(hub, "cloud/flaky");
	const ask = async (code: string, path = "/chat/completions", more = {}) => {
		const response = await post(path, {
			model: "flaky",
			max_tokens: 5,
			messages: [{ role: "user", content: `fail:${code}` }],
			input: `fail:${code}`,
			...more,
		});
		return [response.status, (await response.json()) as Json] as const;
	};
	expect(await ask("too_long")).toMatchObject([400, { error: { code: "context_length_exceeded" } }]);
	expect(await ask("too_long", "/messages")).toMatchObject([
		400,
		{ error: { message: expect.stringMatching(/^prompt is too long/) } },
	]);
	expect(await ask("overloaded")).toMatchObject([503, {}]);
	expect(await ask("overloaded", "/messages")).toMatchObject([529, { error: { type: "overloaded_error" } }]);
	expect(await ask("overloaded", "/responses", { stream: true })).toMatchObject([503, {}]);
	expect(await ask("auth")).toMatchObject([403, {}]);
	expect(await ask("x", "/responses", { previous_response_id: "r" })).toMatchObject([400, {}]);
	expect(await ask("x", "/nothing")).toMatchObject([404, { error: {} }]);
	expect(await ask("x", "/chat/completions", { messages: 3 })).toMatchObject([400, {}]);
	expect((await post("/messages", 3)).status).toBe(400);
	// None of these shapes may bring the hub down.
	for (const messages of [
		[null],
		[{ role: "user", content: [null, 4, {}] }],
		[{ role: "assistant", tool_calls: "x" }],
		[],
	])
		for (const path of ["/chat/completions", "/messages", "/responses"])
			expect((await post(path, { model: "big", messages, input: messages })).status).toBeLessThan(500);
});

test("a slow model: the program hears something all the while, and a late failure still arrives", async () => {
	const { hub, url, key, openai, claude } = await start({ quiet: 30 });
	hub.adapters.openai = {
		async *stream(_target, call) {
			await wait(120, undefined, { signal: call.signal });
			if (JSON.stringify(call.messages).includes("break")) throw new Error("Snapped.");
			yield { type: "text", text: "Late" };
			await wait(100);
			yield {
				type: "done",
				stop: "end",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				message: { role: "assistant", content: [{ type: "text", text: "Late" }] },
			};
		},
		list: async () => [],
	};
	const raw = await fetch(`${url}/v1/messages`, {
		method: "POST",
		headers: { "x-api-key": key },
		body: JSON.stringify({
			model: "auto",
			stream: true,
			max_tokens: 5,
			messages: [{ role: "user", content: "x" }],
		}),
	});
	expect((await raw.text()).match(/event: ping/g)!.length).toBeGreaterThan(2);
	const messages = [{ role: "user" as const, content: "x" }];
	expect(await claude.beta.messages.stream({ model: "auto", max_tokens: 5, messages }).finalText()).toBe(
		"Late",
	);
	expect(await openai.chat.completions.stream({ model: "auto", messages }).finalContent()).toBe("Late");
	const broken = [{ role: "user" as const, content: "break" }];
	await expect(
		claude.beta.messages.stream({ model: "auto", max_tokens: 5, messages: broken }).finalText(),
	).rejects.toThrow("Snapped");
	await expect(
		openai.chat.completions.stream({ model: "auto", messages: broken }).finalContent(),
	).rejects.toThrow("Snapped");
	const failed = await openai.responses.create({ model: "auto", input: "break", stream: true });
	const last: Json[] = [];
	for await (const one of failed) last.push(one);
	expect(last.at(-1)).toMatchObject({
		type: "response.failed",
		response: { status: "failed", error: { message: "Snapped." } },
	});
});

test("a program that hangs up stops the model, and what it used is written down", async () => {
	const { openai, hub, calls, ledger } = await start();
	const stream = await openai.chat.completions.create({
		model: "big",
		stream: true,
		messages: [{ role: "user", content: "slow" }],
	});
	let heard = 0;
	for await (const _ of stream) if (++heard > 3) break;
	await vi.waitFor(() => expect(ledger()).toMatchObject([{ status: "stopped" }]));
	expect(calls[0]!.signal.aborted).toBe(true);

	const gone = new AbortController();
	const whole = openai.chat.completions.create(
		{ model: "big", messages: [{ role: "user", content: "slow" }] },
		{ signal: gone.signal },
	);
	await wait(80);
	gone.abort();
	await expect(whole).rejects.toThrow();
	await vi.waitFor(() => expect(ledger()).toHaveLength(2));
	expect(hub.db.all("SELECT * FROM quota_holds")).toEqual([]);
});
