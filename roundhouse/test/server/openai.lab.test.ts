// The adapter against a real llama-server. LAB is a folder with bin/llama-server and gguf/Qwen3-0.6B-Q8_0.gguf.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { AdapterEvent, Call, Target } from "../../src/server/providers/adapter.ts";
import { openai } from "../../src/server/providers/openai.ts";
import type { Message } from "../../src/shared/llm.ts";
import { user } from "./helpers.ts";

const lab = process.env.LAB;
describe.skipIf(!lab)("llama-server", () => {
	let target: Target;
	let stop = async () => {};
	const signal = new AbortController().signal;
	const run = async (call: Partial<Call>) => {
		const events: AdapterEvent[] = [];
		for await (const event of openai.stream(target, { messages: [], signal, ...call })) events.push(event);
		return { events, done: events.at(-1) as Extract<AdapterEvent, { type: "done" }> };
	};

	beforeAll(async () => {
		const port = await new Promise<number>((done) => {
			const probe = createServer().listen(0, "127.0.0.1", () => {
				const { port } = probe.address() as { port: number };
				probe.close(() => done(port));
			});
		});
		const model = `${lab}/gguf/Qwen3-0.6B-Q8_0.gguf`;
		const args = [
			"-m",
			model,
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			"-c",
			"4096",
			"-np",
			"1",
			"-t",
			"3",
		];
		const child = spawn(`${lab}/bin/llama-server`, args, { stdio: "ignore" });
		stop = () =>
			new Promise((done) => {
				child.on("exit", () => done());
				child.kill();
			});
		target = {
			provider: "lab",
			baseUrl: `http://127.0.0.1:${port}/v1`,
			key: null,
			name: "qwen",
			local: true,
		};
		// Only until the port is open: waiting for the model is the adapter's work.
		for (let tries = 0; tries < 100; tries++) {
			if (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null)) return;
			await new Promise((done) => setTimeout(done, 50));
		}
	}, 30_000);
	afterAll(() => stop());

	test("asked while it loads: thinks, answers and counts", async () => {
		const { events, done } = await run({ messages: [user("Say hi.")], maxOutput: 2500 });
		expect(events.some((event) => event.type === "thinking")).toBe(true);
		expect(events.some((event) => event.type === "text")).toBe(true);
		expect(done.stop).toBe("end");
		expect(done.usage.input).toBeGreaterThan(5);
		expect(done.usage.output).toBeGreaterThan(5);
	}, 90_000);

	test("calls a tool and uses the result, after a call it got wrong", async () => {
		const weather = {
			name: "get_weather",
			description: "The current weather in a city",
			schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
		};
		const question = user("Use the get_weather tool to find the weather in Oslo.");
		const { done } = await run({ messages: [question], tools: [weather], maxOutput: 800 });
		expect(done.stop).toBe("tool");
		const call = done.message.content.find((part) => part.type === "tool_call")!;
		expect(call).toMatchObject({ name: "get_weather", args: { city: expect.stringContaining("Oslo") } });
		const result = (callId: string, content: string, isError = false): Message => ({
			role: "tool",
			content: [{ type: "tool_result", callId, content, isError }],
		});
		const wrong: Message = {
			role: "assistant",
			content: [{ type: "tool_call", id: "w", name: "get_weather", args: "{city" }],
		};
		const messages = [
			question,
			wrong,
			result("w", "not JSON", true),
			done.message,
			result(call.id, "Snow, -7 C"),
		];
		const next = await run({ messages, tools: [weather], maxOutput: 800 });
		expect(JSON.stringify(next.done.message.content)).toMatch(/snow|-7/i);
	}, 90_000);

	test("answers in a schema", async () => {
		const schema = {
			type: "object",
			properties: { sum: { type: "integer" } },
			required: ["sum"],
			additionalProperties: false,
		};
		const { done } = await run({
			messages: [user("2+3? Answer as JSON. /no_think")],
			format: { name: "sum", schema },
			maxOutput: 600,
		});
		const text = done.message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
		expect(JSON.parse(text)).toEqual({ sum: expect.any(Number) });
	}, 90_000);

	test("stops in the middle, and the server stops with it", async () => {
		const stopper = new AbortController();
		const stream = openai.stream(target, {
			messages: [user("Write a very long story.")],
			signal: stopper.signal,
		});
		const read = async () => {
			let count = 0;
			for await (const _ of stream) if (++count === 5) stopper.abort();
		};
		await expect(read()).rejects.toMatchObject({ code: "stopped" });
		await expect
			.poll(
				async () => {
					const slots = await fetch(target.baseUrl.replace("/v1", "/slots"));
					return ((await slots.json()) as { is_processing: boolean }[]).some((slot) => slot.is_processing);
				},
				{ timeout: 5000 },
			)
			.toBe(false);
	}, 30_000);

	test("too long is said as such, and the list knows the real context", async () => {
		await expect(run({ messages: [user("word ".repeat(6000))] })).rejects.toMatchObject({ code: "too_long" });
		expect(await openai.list(target, signal)).toEqual([
			expect.objectContaining({
				context: 4096,
				label: "Qwen3-0.6B-Q8_0",
				tools: true,
				thinking: true,
				images: false,
			}),
		]);
	}, 30_000);
});
