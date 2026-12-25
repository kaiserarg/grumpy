import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import type { AdapterEvent } from "../../src/server/providers/adapter.ts";
import { Redaction } from "../../src/server/redact.ts";
import type { Message, Part } from "../../src/shared/llm.ts";
import { addModel, collect, testHub, user } from "./helpers.ts";

const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const random = (length: number, from = letters) =>
	[...randomBytes(length)].map((byte) => from[byte % from.length]).join("");
const upper = letters.slice(0, 26) + letters.slice(52);

// Made up here, each time anew, so that nothing in this file looks like a key to a scanner.
const make: Record<string, () => string> = {
	hub: () => `rh-${random(32)}`,
	anthropic: () => `sk-ant-${random(40)}`,
	openai: () => `sk-proj-1${random(40)}`,
	google: () => `AIza${random(35)}`,
	aws: () => `AKIA${random(16, upper)}`,
	github: () => `ghp_${random(36)}`,
	gitlab: () => `glpat-${random(20)}`,
	slack: () => `xoxb-${random(24)}`,
	stripe: () => `sk_live_${random(24)}`,
	npm: () => `npm_${random(36)}`,
	jwt: () => `eyJ${random(20)}.eyJ${random(30)}.${random(43)}`,
	pem: () =>
		`-----BEGIN RSA PRIVATE KEY-----\n${random(64)}\n${random(64)}\n${random(20)}==\n-----END RSA PRIVATE KEY-----`,
};
const hide = (...texts: string[]) => new Redaction("salt", texts.map(user));
const textOf = (message: Message | undefined) =>
	(message?.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
const seen = (redaction: Redaction, at = 0) => textOf(redaction.messages[at]);

test("knows keys by their shape, wherever they stand", () => {
	for (const [kind, key] of Object.entries(make))
		for (const around of [
			["", ""],
			["use ", " please"],
			['{"key":"', '"}'],
			["KEY=", "\n"],
			["(", ").\nBye"],
		]) {
			const secret = key();
			const redaction = hide(`${around[0]}${secret}${around[1]}`);
			expect(seen(redaction), kind).toMatch(/RH_SECRET_[0-9a-f]{12}/);
			expect(seen(redaction), kind).not.toContain(secret.slice(-12));
			expect(redaction.restore(seen(redaction))).toBe(`${around[0]}${secret}${around[1]}`);
		}
});

test("lines of .env, passwords in addresses, sign-in headers", () => {
	const hidden = [
		["DB_PASSWORD=hunter2hunter2", "hunter2hunter2"],
		["export STRIPE_TOKEN='abc123def456'", "abc123def456"],
		["postgres://app:p4ssw0rd99@db.example/main", "p4ssw0rd99"],
		["curl -H 'Authorization: Bearer 0123456789abcdefgh'", "0123456789abcdefgh"],
		// Put together here, so that secret scanners don't take it for a real one.
		[`aws_secret_access_key = ${letters.slice(0, 40)}`, letters.slice(0, 40)],
	];
	for (const [line, secret] of hidden) {
		const redaction = hide(line!);
		expect(seen(redaction), line).not.toContain(secret);
		expect(redaction.count, line).toBe(1);
	}
});

test("leaves alone what only looks a little like one", () => {
	const plain = [
		"API_KEY=process.env.API_KEY",
		"const API_KEY = process.env.KEY1;",
		"MAX_TOKENS=128000000",
		"TOKENIZER=Qwen/Qwen3-8B-long-name",
		"SECRET_KEY=$(cat key1.txt)",
		"SSH_KEY=/home/me/.ssh/id_ed25519",
		"API_KEY=your-key-here",
		"postgres://user:password@localhost/db",
		"http://127.0.0.1:4100/chat@2",
		"commit 5090ef2c1c1a8dd6a5b0c5d3f2e1a0b9c8d7e6f5",
		'if (text.includes("-----BEGIN PRIVATE KEY-----")) return true;',
		"class sk-folding-cube-animation-wrapper",
		"5f0c1f86-1f0e-4a52-9a53-3a0a0a6b1d11",
	];
	for (const text of plain) expect(seen(hide(text)), text).toBe(text);
});

test("the same secret is hidden everywhere, also where it doesn't look like one, and always the same way", () => {
	const key = make.github!();
	const first = hide(`token ${key}`);
	const later = hide(`token ${key}`, `it was glued to this:x${key}y`, "and more");
	expect(later.messages[0]).toEqual(first.messages[0]);
	expect(JSON.stringify(later.messages)).not.toContain(key);
	expect(new Redaction("other", [user(key)]).messages).not.toEqual(hide(key).messages);
});

test("tool calls and results are searched, and a provider's own block isn't touched", () => {
	const key = make.openai!();
	const block = { signature: "abc", data: key };
	const content: Part[] = [
		{ type: "thinking", text: `so ${key}`, opaque: { provider: "p", model: "m", block } },
		{ type: "tool_call", id: "1", name: "write", args: { files: [{ text: `K=${key}` }], n: 3 } },
		{ type: "tool_result", callId: "1", content: `wrote ${key}` },
	];
	const [message] = new Redaction("salt", [{ role: "assistant", content }]).messages;
	const [thinking, call, result] = message!.content;
	expect(thinking).toMatchObject({ opaque: { block }, text: expect.stringMatching(/^so RH_SECRET_/) });
	expect(JSON.stringify([call, result])).not.toContain(key);
	expect(call).toMatchObject({ args: { n: 3 } });
});

test("comes back whole however the answer is cut", async () => {
	for (let round = 0; round < 300; round++) {
		const kinds = Object.keys(make);
		const secrets = Array.from({ length: 1 + (round % 4) }, () =>
			make[kinds[Math.floor(Math.random() * kinds.length)]!]!(),
		);
		const redaction = hide(secrets.join("\n"));
		const marks = seen(redaction).split("\n");
		expect(marks).toHaveLength(secrets.length);
		// Between them, things that begin like a marker and aren't, and a marker nobody gave out.
		const noise = () =>
			["", " ", "RH_", "RH_SECRET_", "RH_SECRET_12ab ", "RR", "RH_SECRET_000000000000", "é\n"][
				Math.floor(Math.random() * 8)
			]!;
		let sent = "";
		let wanted = "";
		for (const [at, mark] of marks.entries()) {
			const between = noise();
			sent += `${between}|${mark}`;
			wanted += `${between}|${secrets[at]}`;
		}
		const tail = noise();
		sent += tail;
		wanted += tail;
		async function* stream(): AsyncGenerator<AdapterEvent> {
			for (let at = 0; at < sent.length; ) {
				const size = 1 + Math.floor(Math.random() * 14);
				yield { type: "text", text: sent.slice(at, at + size) };
				at += size;
			}
			yield { type: "tool_call", id: "1", name: "x", args: { [marks[0]!]: [sent] } };
			yield {
				type: "done",
				stop: "end",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				message: { role: "assistant", content: [{ type: "text", text: sent }] },
			};
		}
		let text = "";
		for await (const event of redaction.answer(stream())) {
			if (event.type === "text") text += event.text;
			if (event.type === "tool_call") expect(event.args).toEqual({ [secrets[0]!]: [wanted] });
			if (event.type === "done") expect(textOf(event.message)).toBe(wanted);
		}
		expect(text).toBe(wanted);
	}
});

test("what was held back still comes when the stream breaks", async () => {
	const redaction = hide(make.npm!());
	async function* stream(): AsyncGenerator<AdapterEvent> {
		yield { type: "text", text: "see RH_SEC" };
		throw new Error("gone");
	}
	let text = "";
	await expect(async () => {
		for await (const event of redaction.answer(stream())) if (event.type === "text") text += event.text;
	}).rejects.toThrow("gone");
	expect(text).toBe("see RH_SEC");
});

test("a long history takes no noticeable time", () => {
	const text = `${"const value = compute(input_token, KEY_NAME); // a://b:c AIza sk- eyJ -----BEGIN\n".repeat(25_000)}`;
	const started = performance.now();
	hide(text);
	expect(performance.now() - started).toBeLessThan(1500);
});

test("a cloud model gets markers, a local one the text, and the person sees neither", async () => {
	const { hub, calls } = testHub();
	addModel(hub, "cloud/good");
	addModel(hub, "home/small");
	const key = make.anthropic!();
	const who = { type: "chat", id: "c", project: "p1" } as const;
	const ask = async (model: string) =>
		collect(dispatch(hub, { model, messages: [user(`call it ${key}`)], who }));

	const cloud = await ask("cloud/good");
	expect(JSON.stringify(calls[0]!.messages)).not.toContain(key);
	expect(cloud.text).toBe(`good heard: call it ${key}`);
	expect(cloud.last).toMatchObject({ type: "done", message: { content: [{ text: cloud.text }] } });
	expect(cloud.all.find((event) => event.type === "secrets")).toEqual({
		type: "secrets",
		count: 1,
		kinds: ["Anthropic key"],
		kept: true,
	});

	const local = await ask("home/small");
	expect(JSON.stringify(calls[1]!.messages)).toContain(key);
	expect(local.all.some((event) => event.type === "secrets")).toBe(false);

	hub.db.set("secrets:p1", "warn");
	const warned = await ask("cloud/good");
	expect(JSON.stringify(calls[2]!.messages)).toContain(key);
	expect(warned.all.find((event) => event.type === "secrets")).toMatchObject({ kept: false });

	hub.db.set("secrets:p1", "off");
	expect((await ask("cloud/good")).all.some((event) => event.type === "secrets")).toBe(false);
});

test("falling back from this machine to the cloud hides them too", async () => {
	const { hub, calls } = testHub();
	addModel(hub, "home/flaky", { tier: 3, price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
	addModel(hub, "cloud/flaky", { tier: 1 });
	addModel(hub, "cloud/good", { tier: 1 });
	const key = make.slack!();
	await collect(
		dispatch(hub, {
			model: "auto",
			messages: [user(`fail:overloaded ${key}`)],
			who: { type: "chat", id: "c" },
		}),
	);
	for (const call of calls)
		expect(JSON.stringify(call.messages).includes(key), call.provider).toBe(call.provider === "home");
	expect(calls.some((call) => call.provider === "cloud")).toBe(true);
});
