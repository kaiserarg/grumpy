import { expect, test } from "vitest";
import { boardOf } from "../../src/server/board/board.ts";
import { split } from "../../src/server/board/split.ts";
import { addProject, addTask } from "../../src/server/board/store.ts";
import { dispatch } from "../../src/server/dispatch.ts";
import { type AdapterEvent, type Call, ProviderError } from "../../src/server/providers/adapter.ts";
import { modeFor, setMode } from "../../src/server/quota/mode.ts";
import type { ErrorCode, Message, RunRequest } from "../../src/shared/llm.ts";
import { fakeWorker, put, repo, sh, until } from "./board.ts";
import { addModel, collect, testApp, testHub, user } from "./helpers.ts";

const who = { type: "chat", id: "c1" } as const;
const ask = (text: string, more: Partial<RunRequest> = {}): RunRequest => ({
	model: "auto",
	messages: [user(text)],
	kind: "hard",
	who,
	...more,
});
/** Says these first, then breaks. */
const breaks = (code: ErrorCode, ...first: AdapterEvent[]) =>
	(function* () {
		yield* first;
		throw new ProviderError(code, `Pretend ${code}.`);
	})() as unknown as AdapterEvent[];
/** The model named `a`, the best, breaks. The others answer. */
const firstBreaks = (code: ErrorCode, ...first: AdapterEvent[]) => ({
	script: (_: Call, name: string) => (name === "a" ? breaks(code, ...first) : undefined),
});
const rows = (hub: ReturnType<typeof testHub>["hub"]) =>
	hub.db.all<{ model: string; status: string; output: number }>(
		"SELECT model, status, output FROM ledger ORDER BY id",
	);
const other = (hub: ReturnType<typeof testHub>["hub"]) =>
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, local, needs_key) VALUES ('other', 'Other', 'openai', 'http://127.0.0.1:2', 0, 0)",
	);

test("a provider that breaks or limits in the middle of an answer: what came stays, is charged, and nobody else goes on", async () => {
	for (const code of ["unreachable", "rate_limit"] as const) {
		const { hub, calls } = testHub(firstBreaks(code, { type: "text", text: "The first half of it" }));
		addModel(hub, "cloud/a", { tier: 3 });
		addModel(hub, "home/b", { tier: 1 });
		const { text, last, all } = await collect(dispatch(hub, ask("hello")));
		expect(text).toBe("The first half of it");
		expect(last).toMatchObject({ type: "error", code });
		expect(all.some((event) => event.type === "switched")).toBe(false);
		expect(calls).toHaveLength(1);
		expect(rows(hub)).toMatchObject([{ model: "cloud/a", status: "error" }]);
		expect(rows(hub)[0]!.output).toBeGreaterThan(0);
		// The next question goes elsewhere at once. (A lost connection is looked at again, and this one is back.)
		if (code === "unreachable") continue;
		const next = await collect(dispatch(hub, ask("and now?")));
		expect(next.last).toMatchObject({ type: "done", model: "home/b" });
	}
});

test("a model that only thought is replaced, but not under an app that was shown the thinking", async () => {
	const { hub } = testHub(firstBreaks("overloaded", { type: "thinking", text: "Let me see." }));
	addModel(hub, "cloud/a", { tier: 3 });
	addModel(hub, "cloud/b", { tier: 1 });
	expect((await collect(dispatch(hub, ask("hello")))).last).toMatchObject({ type: "done", model: "cloud/b" });
	const { hub: second } = testHub(firstBreaks("overloaded", { type: "thinking", text: "Let me see." }));
	addModel(second, "cloud/a", { tier: 3 });
	addModel(second, "cloud/b", { tier: 1 });
	const app = await collect(dispatch(second, ask("hello", { who: { type: "app", id: "x" } })));
	expect(app.last).toMatchObject({ type: "error", code: "overloaded" });
});

test("a dead key or connection passes over the provider's other models", async () => {
	for (const code of ["auth", "unreachable"] as const) {
		const { hub, calls } = testHub(firstBreaks(code));
		other(hub);
		addModel(hub, "cloud/a", { tier: 3 });
		addModel(hub, "cloud/a2", { tier: 3 });
		addModel(hub, "other/b", { tier: 1 });
		const { last } = await collect(dispatch(hub, ask("hello")));
		expect(last).toMatchObject({ type: "done", model: "other/b" });
		expect(calls.map((call) => call.name)).toEqual(["a", "b"]);
	}
	const { hub, calls } = testHub(firstBreaks("auth"));
	addModel(hub, "cloud/a", { tier: 3 });
	addModel(hub, "cloud/a2", { tier: 1 });
	expect((await collect(dispatch(hub, ask("hello")))).last).toMatchObject({ type: "error", code: "auth" });
	expect(calls).toHaveLength(1);
});

test("too long for one is not sent to a smaller one", async () => {
	const { hub, calls } = testHub(firstBreaks("too_long"));
	addModel(hub, "cloud/a", { tier: 3, context: 100_000 });
	addModel(hub, "cloud/small", { tier: 2, context: 50_000 });
	addModel(hub, "cloud/big", { tier: 1, context: 200_000 });
	expect((await collect(dispatch(hub, ask("hello")))).last).toMatchObject({
		type: "done",
		model: "cloud/big",
	});
	expect(calls.map((call) => call.name)).toEqual(["a", "big"]);

	const { hub: second, calls: sent } = testHub(firstBreaks("overloaded"));
	addModel(second, "cloud/a", { tier: 3, context: 100_000 });
	addModel(second, "cloud/small", { tier: 2, context: 8_000 });
	const long = await collect(dispatch(second, ask("word ".repeat(12_000))));
	expect(long.last).toMatchObject({ type: "error", code: "overloaded" });
	expect(sent).toHaveLength(1);
});

test("a conversation with tool calls moves to another model whole", async () => {
	const tools = [{ name: "read", description: "", schema: {} }];
	const messages: Message[] = [
		user("what is in a.txt?"),
		{
			role: "assistant",
			content: [
				{
					type: "thinking",
					text: "I should look.",
					opaque: { provider: "cloud", model: "a", block: { signature: "s" } },
				},
				{ type: "tool_call", id: "call.1", name: "read", args: { path: "a.txt" } },
			],
		},
		{ role: "tool", content: [{ type: "tool_result", callId: "call.1", content: "hello" }] },
	];
	const { hub, calls } = testHub(firstBreaks("overloaded"));
	addModel(hub, "cloud/a", { tier: 3 });
	addModel(hub, "cloud/mute", { tier: 3, tools: false });
	addModel(hub, "home/b", { tier: 1 });
	const { last } = await collect(dispatch(hub, ask("", { messages, tools, kind: "agent" })));
	expect(last).toMatchObject({ type: "done", model: "home/b" });
	expect(calls.map((call) => call.name)).toEqual(["a", "b"]);
	expect(calls[1]!.messages).toEqual(messages);
	expect(calls[1]!.tools).toEqual(tools);
});

test("the ledger says why the second model had its turn", async () => {
	const { hub } = testHub(firstBreaks("overloaded"));
	addModel(hub, "cloud/a", { tier: 3 });
	addModel(hub, "cloud/b", { tier: 1 });
	await collect(dispatch(hub, ask("hello")));
	const [, second] = hub.db.all<{ decision: string }>("SELECT decision FROM ledger ORDER BY id");
	expect(JSON.parse(second!.decision)).toMatchObject({
		chosen: "cloud/b",
		why: "cloud/a couldn't answer, and cloud/b was the next best. Pretend overloaded.",
	});
});

test("what is private stays here when the local model fails, whoever asks and however", async () => {
	const { hub, calls } = testHub(firstBreaks("overloaded"));
	addModel(hub, "home/a", { tier: 1 });
	addModel(hub, "cloud/b", { tier: 3 });
	const failed = async (request: RunRequest) => {
		expect((await collect(dispatch(hub, request))).last.type).toBe("error");
		expect(calls.every((call) => call.provider === "home")).toBe(true);
	};
	await failed(ask("hello", { private: true }));
	await failed(ask("hello", { private: true, model: "home/a", fallback: true }));
	await failed(ask("hello", { private: true, model: "cloud/b", fallback: true }));
	await failed(ask("hello", { mode: "local" }));
	expect(calls.length).toBeGreaterThan(2);
});

test("splitting a goal of a Local only project never asks the cloud", async () => {
	const { hub, calls } = testHub();
	addModel(hub, "cloud/b", { tier: 3 });
	const project = addProject(hub, repo(), { target: "main" });
	setMode(hub, "local", { type: "project", id: project.id });
	await expect(split(hub, project.id, "a goal")).rejects.toThrow(/Local only/);
	expect(calls).toHaveLength(0);
});

test("Claude Code gets no task of a Local only project", async () => {
	const { worker, runs } = fakeWorker(() => undefined);
	const path = repo();
	const { hub } = testHub({ workers: { "claude-code": worker } });
	const project = addProject(hub, path, { target: "main", agents: 1, worker: "claude-code", review: true });
	setMode(hub, "local", { type: "project", id: project.id });
	const board = boardOf(hub);
	addTask(hub, project.id, { title: "Something private" }, "person");
	board.start();
	const idle = () => board.idle(project.id);
	expect(await until("it says why", idle)).toMatch(/Claude Code works in the cloud/);
	expect(runs).toHaveLength(0);
	setMode(hub, null, { type: "project", id: project.id });
	board.kick();
	await until("it starts", () => runs.length);
});

test("switching to Local only stops Claude Code at work, and keeps what it did", async () => {
	const { worker, runs } = fakeWorker((run) => {
		put(run.worktree, { "half.txt": "half" });
		return new Promise(() => {});
	});
	const path = repo();
	const { hub } = testHub({ workers: { "claude-code": worker } });
	const project = addProject(hub, path, { target: "main", agents: 1, worker: "claude-code", review: true });
	const board = boardOf(hub);
	const task = addTask(hub, project.id, { title: "Something private" });
	board.start();
	await until("it works", () => runs.length);
	setMode(hub, "local", { type: "project", id: project.id });
	const ended = await until("it stopped", () =>
		hub.db.get<{ note: string }>("SELECT note FROM runs WHERE task = ? AND ended_at IS NOT NULL", task.id),
	);
	expect(ended.note).toMatch(/switched to Local only/);
	expect(hub.db.get("SELECT state, stuck FROM tasks WHERE id = ?", task.id)).toEqual({
		state: "ready",
		stuck: null,
	});
	expect(sh(path, `git show ${runs[0]!.branch}:half.txt`)).toBe("half");
	await until("it says why it waits", () => board.idle(project.id));
	expect(runs).toHaveLength(1);
});

test("an answer from the cloud stops when its conversation is made private", async () => {
	const { hub, call } = await testApp();
	addModel(hub, "cloud/good");
	const started = await call("/api/chat", { json: { text: "slow" } });
	const { id } = (await started.json()) as { id: string };
	const state = () =>
		hub.db.get<{ state: string }>("SELECT state FROM messages WHERE conversation = ? ORDER BY id DESC", id)!
			.state;
	await until("it writes", () => state() === "writing");
	expect((await call(`/api/chat/${id}`, { method: "PATCH", json: { private: true } })).status).toBe(200);
	await until("it stopped", () => state() === "stopped");
});

test("a program can't ask its way out of Local only", () => {
	const { hub } = testHub();
	const app = { type: "app", id: "app1" } as const;
	hub.db.run(
		"INSERT INTO apps (id, name, key_hash, key_hint, created_at) VALUES ('app1', 'App', 'h', 'k', '2026-01-01')",
	);
	expect(modeFor(hub, { who: app, mode: "best" })).toBe("best");
	setMode(hub, "local");
	expect(modeFor(hub, { who: app, mode: "best" })).toBe("local");
	setMode(hub, "auto");
	setMode(hub, "local", app);
	expect(modeFor(hub, { who: app, mode: "best" })).toBe("local");
	setMode(hub, "thrifty", app);
	expect(modeFor(hub, { who: app, mode: "local" })).toBe("local");
});
