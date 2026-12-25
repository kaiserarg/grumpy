import { setTimeout as wait } from "node:timers/promises";
import { expect, test } from "vitest";
import { Chats } from "../../src/server/chat/chat.ts";
import { type Behind, type Conversation, type Grown, type Thread, titleOf } from "../../src/shared/chat.ts";
import { addModel, testApp } from "./helpers.ts";

const pixel =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function open(options: Parameters<typeof testApp>[0] = {}) {
	const { hub, calls, call } = await testApp(options);
	const get = async <T>(path: string) => (await (await call(`/api/chat${path}`)).json()) as T;
	const post = (path: string, json: unknown, method = "POST") => call(`/api/chat${path}`, { method, json });
	const start = async (json: Record<string, unknown>) => {
		const answer = await post("", json);
		expect(answer.status).toBe(200);
		return ((await answer.json()) as { id: string }).id;
	};
	const thread = (id: string) => get<Thread>(`/${id}`);
	/** The thread once nothing is being written. */
	const settled = async (id: string) => {
		for (let i = 0; i < 200; i++) {
			const now = await thread(id);
			if (!now.writing) return now;
			await wait(10);
		}
		throw new Error("Still writing");
	};
	return { hub, calls, call, get, post, start, thread, settled };
}

test("an answer is kept though no page watches, and says what it cost", async () => {
	const { hub, start, settled, get } = await open();
	addModel(hub, "cloud/good");
	const id = await start({ text: "Hello there, what is a turntable?" });
	const thread = await settled(id);
	expect(thread.title).toBe("What is a turntable?");
	expect(thread.messages.map((one) => [one.role, one.state, one.text])).toEqual([
		["user", "done", "Hello there, what is a turntable?"],
		["assistant", "done", "good heard: Hello there, what is a turntable?"],
	]);
	expect(thread.messages[1]).toMatchObject({ model: "cloud/good", cost: (10 + 25) / 1e6, paid: true });
	const behind = await get<Behind>(`/${id}/messages/${thread.messages[1]!.id}/behind`);
	expect(behind.decision?.chosen).toBe("cloud/good");
	expect(behind.tokens).toEqual({ input: 10, output: 5, cached: 0 });
});

test("the person is told when a secret was kept from a cloud model, and when it wasn't", async () => {
	const { hub, calls, get, start, settled } = await open();
	addModel(hub, "cloud/good");
	const ask = async () => {
		const id = await start({ text: `my key is ${secret}` });
		const { text, id: message } = (await settled(id)).messages[1]!;
		return { text, note: (await get<Behind>(`/${id}/messages/${message}/behind`)).note };
	};
	const secret = `sk-ant-${"a1B2".repeat(8)}`;
	const kept = await ask();
	expect(JSON.stringify(calls[0]!.messages)).not.toContain(secret);
	expect(kept.text).toContain(secret);
	expect(kept.note).toBe(
		"A secret in this conversation (Anthropic key) stayed here. The model got a stand-in instead.",
	);
	hub.db.set("secrets", "warn");
	const sent = await ask();
	expect(sent.note).toContain("went to the provider");
});

test("the model is shown the conversation, not what an edit or a retry replaced", async () => {
	const { hub, calls, start, settled, post } = await open();
	addModel(hub, "cloud/good");
	const id = await start({ text: "one" });
	await settled(id);
	await post(`/${id}/messages`, { text: "two" });
	await settled(id);
	await post(`/${id}/edit`, { text: "three" });
	await settled(id);
	await post(`/${id}/again`, {});
	const thread = await settled(id);
	expect(thread.messages.map((one) => one.text)).toEqual([
		"one",
		"good heard: one",
		"three",
		"good heard: three",
	]);
	expect(
		calls.at(-1)!.messages.map((one) => one.content.map((part) => (part.type === "text" ? part.text : ""))),
	).toEqual([["one"], ["good heard: one"], ["three"]]);
});

test("pieces that a page is told about join up with what it read", async () => {
	const { hub, start, thread, post } = await open();
	addModel(hub, "cloud/good");
	const grown: Grown[] = [];
	hub.bus.listen((event) => event.topic === "answers" && grown.push(event.data as Grown));
	const id = await start({ text: "slow" });
	await wait(150);
	const early = (await thread(id)).messages[1]!;
	expect(early.state).toBe("writing");
	expect(early.text).toMatch(/^(and )+$/);
	await wait(150);
	await post(`/${id}/stop`, {});
	const { messages } = await thread(id);
	expect(messages[1]!.state).toBe("stopped");
	let text = early.text;
	for (const piece of grown) {
		expect(piece.at).toBeLessThanOrEqual(text.length);
		text = text.slice(0, piece.at) + piece.text;
	}
	expect(text).toBe(messages[1]!.text);
	expect(text.length).toBeGreaterThan(early.text.length);
	expect(grown.length).toBeLessThan(messages[1]!.text.length / 4 + 2);
});

test("one answer at a time in a conversation", async () => {
	const { hub, start, post, thread } = await open();
	addModel(hub, "cloud/good");
	const id = await start({ text: "slow" });
	expect((await post(`/${id}/messages`, { text: "and?" })).status).toBe(409);
	expect((await post(`/${id}/edit`, { text: "and?" })).status).toBe(409);
	expect((await post(`/${id}/again`, {})).status).toBe(409);
	await post(`/${id}/stop`, {});
	expect((await thread(id)).messages).toHaveLength(2);
	expect((await post(`/${id}/messages`, { text: "and?" })).status).toBe(200);
});

test("an error stays in its place, and trying again works", async () => {
	const { hub, calls, start, settled, post } = await open();
	addModel(hub, "cloud/flaky");
	const id = await start({ text: "fail:timeout" });
	const failed = await settled(id);
	expect(failed.messages[1]).toMatchObject({
		state: "failed",
		text: "",
		error: { code: "timeout", message: "Pretend timeout." },
	});
	await post(`/${id}/messages`, { text: "hello" });
	await settled(id);
	// The two questions reach the model as one turn.
	expect(calls.at(-1)!.messages).toHaveLength(1);
	expect(calls.at(-1)!.messages[0]!.content).toHaveLength(2);
});

test("a replaced answer comes back, until the conversation goes on", async () => {
	const { hub, start, settled, thread, post } = await open();
	addModel(hub, "cloud/good");
	addModel(hub, "cloud/other");
	const id = await start({ text: "one", model: "cloud/good" });
	const before = await settled(id);
	const retried = (await (await post(`/${id}/again`, { model: "cloud/other" })).json()) as { cut: string };
	expect((await settled(id)).messages[1]!.text).toBe("other heard: one");
	expect((await thread(id)).model).toBe("cloud/good");
	expect((await post(`/${id}/undo`, { cut: retried.cut })).status).toBe(200);
	expect((await thread(id)).messages).toEqual(before.messages);

	const edited = (await (await post(`/${id}/edit`, { text: "slow" })).json()) as { cut: string };
	expect((await post(`/${id}/undo`, { cut: edited.cut })).status).toBe(200); // while it is being written
	expect((await thread(id)).messages).toEqual(before.messages);

	const again = (await (await post(`/${id}/again`, {})).json()) as { cut: string };
	await settled(id);
	await post(`/${id}/messages`, { text: "two" });
	await settled(id);
	expect((await post(`/${id}/undo`, { cut: again.cut })).status).toBe(409);
	expect((await thread(id)).messages).toHaveLength(4);
});

test("a private conversation never uses a cloud model by name", async () => {
	const { hub, calls, start, settled, thread, post } = await open();
	addModel(hub, "cloud/good");
	addModel(hub, "home/small");
	expect((await post("", { text: "secret", private: true, model: "cloud/good" })).status).toBe(400);
	const id = await start({ text: "hello", model: "cloud/good" });
	await settled(id);
	await post(`/${id}`, { private: true }, "PATCH");
	expect(await thread(id)).toMatchObject({ private: true, model: "auto" });
	expect((await post(`/${id}`, { model: "cloud/good" }, "PATCH")).status).toBe(400);
	expect((await post(`/${id}/again`, { model: "cloud/good" })).status).toBe(400);
	await post(`/${id}`, { model: "home/small" }, "PATCH");
	await post(`/${id}/messages`, { text: "secret" });
	await settled(id);
	expect(calls.at(-1)!.provider).toBe("home");
});

test("delete can be undone, and search finds what was said", async () => {
	const { hub, start, settled, get, post, call } = await open();
	addModel(hub, "cloud/good");
	const a = await start({ text: "About boats\n\n100% oak" });
	const b = await start({ text: "About trains", images: [{ mime: "image/png", data: pixel }] });
	await settled(a);
	await settled(b);
	const found = async (q: string) =>
		(await get<Conversation[]>(`?q=${encodeURIComponent(q)}`)).map((one) => one.id);
	expect(await found("OAK")).toEqual([a]);
	expect(await found("100%")).toEqual([a]);
	expect(await found("%")).toEqual([a]); // a plain percent sign, not "anything"
	expect(await found("iVBOR")).toEqual([]); // not inside a picture
	expect((await call(`/api/chat/${a}`, { method: "DELETE" })).status).toBe(200);
	expect((await call(`/api/chat/${a}`)).status).toBe(404);
	expect(await found("oak")).toEqual([]);
	await post(`/${a}/restore`, {});
	expect(await found("oak")).toEqual([a]);
});

test("images are kept, shown, and refused when they aren't images", async () => {
	const { hub, calls, start, settled, call, post } = await open();
	addModel(hub, "cloud/good", { images: true });
	const id = await start({ text: "", images: [{ mime: "image/png", data: pixel }] });
	const { messages, title } = await settled(id);
	expect(title).toBe("An image");
	expect(messages[0]).toMatchObject({ images: 1, text: "" });
	const image = await call(`/api/chat/${id}/messages/${messages[0]!.id}/images/0`);
	expect(image.headers.get("content-type")).toBe("image/png");
	expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(pixel);
	expect(calls[0]!.messages[0]!.content[0]).toEqual({ type: "image", mime: "image/png", data: pixel });
	expect((await post("", { text: "x", images: [{ mime: "image/svg+xml", data: pixel }] })).status).toBe(400);
	expect((await post("", { text: "x", images: [{ mime: "image/png", data: "<script>" }] })).status).toBe(400);
	expect((await post("", { text: "  " })).status).toBe(400);
});

test("an answer that was cut off by the hub closing says so", async () => {
	const { hub, start, thread } = await open();
	addModel(hub, "cloud/good");
	const id = await start({ text: "hello" });
	await wait(50);
	hub.db.run("UPDATE messages SET state = 'writing' WHERE json_extract(body, '$.role') = 'assistant'");
	new Chats(hub);
	const { messages, writing } = await thread(id);
	expect(writing).toBe(false);
	expect(messages[1]).toMatchObject({
		state: "stopped",
		error: { message: "The hub closed while this was being written." },
	});
});

test("a conversation too long for a model is refused with words, never cut", async () => {
	const { hub, calls, start, settled, post } = await open();
	addModel(hub, "home/small", { context: 2000 });
	const id = await start({ text: "word ".repeat(4000), model: "home/small" });
	const { messages, tokens } = await settled(id);
	expect(calls).toHaveLength(0);
	expect(messages[1]!.error?.code).toBe("too_long");
	expect(tokens).toBeGreaterThan(4000);
	addModel(hub, "cloud/large");
	await post(`/${id}/again`, { model: "cloud/large" });
	expect((await settled(id)).messages[1]!.state).toBe("done");
	expect(calls).toHaveLength(1);
});

test("asking for another model leaves out those that tried, and tells the router", async () => {
	const { hub, start, settled, post } = await open();
	for (const name of ["a", "b", "c"]) addModel(hub, `cloud/${name}`);
	const id = await start({ text: "hello" });
	const tried = [(await settled(id)).messages[1]!.model];
	for (let i = 0; i < 2; i++) {
		await post(`/${id}/again`, { another: true });
		tried.push((await settled(id)).messages[1]!.model);
	}
	expect(new Set(tried).size).toBe(3);
	expect(hub.db.all("SELECT signal FROM route_feedback")).toEqual([{ signal: "retry" }, { signal: "retry" }]);
});

test("titles", () => {
	const cases: [string, string][] = [
		["hi", "Hi"],
		["Hey Claude, can you please fix this?\n```js\nlet a\n```", "Fix this?"],
		["```ts\nconst a = 1;\n```\nWhy is `a` never read?", "Why is a never read?"],
		["```\nTypeError: x is not a function\n```", "TypeError: x is not a function"],
		["# Plan\n- one", "Plan"],
		["What is 3.5 times 2? I need it for a cake.", "What is 3.5 times 2?"],
		["I want you to write a poem about rain", "Write a poem about rain"],
		["Hello!\n\nWhat's a frog?", "What's a frog?"],
		["日本の鉄道について教えて", "日本の鉄道について教えて"],
		["???", "Untitled"],
	];
	for (const [text, title] of cases) expect(titleOf(text)).toBe(title);
	const long = titleOf(
		"Explain how the railway signalling system in Switzerland decides which train goes first",
	);
	expect(long).toBe("Explain how the railway signalling system in Switzerland…");
});
