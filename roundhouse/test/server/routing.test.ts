import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { ProviderError } from "../../src/server/providers/adapter.ts";
import { choose } from "../../src/server/router/choose.ts";
import { gather } from "../../src/server/router/facts.ts";
import { feedback, outcome } from "../../src/server/router/learn.ts";
import { failed, restUntil, wake } from "../../src/server/router/rest.ts";
import type { RunRequest } from "../../src/shared/llm.ts";
import { addModel, collect, testApp, testHub, user } from "./helpers.ts";

const who = { type: "chat", id: "c1" } as const;
const ask = (text: string, more: Partial<RunRequest> = {}): RunRequest => ({
	model: "auto",
	messages: [user(text)],
	who,
	...more,
});
const stats = (hub: ReturnType<typeof testHub>["hub"]) =>
	hub.db.all<{ model: string; kind: string; good: number; bad: number }>(
		"SELECT model, kind, good, bad FROM route_stats ORDER BY model, kind",
	);

test("a thumb counts once, can change, and can be taken back", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/good");
	const { last } = await collect(dispatch(hub, ask("hello", { kind: "code" })));
	const id = last.type === "done" ? last.ledger : 0;
	feedback(hub, id, "up");
	feedback(hub, id, "up");
	expect(stats(hub)).toEqual([{ model: "cloud/good", kind: "code", good: 1, bad: 0 }]);
	feedback(hub, id, "down");
	expect(stats(hub)[0]).toMatchObject({ good: 0, bad: 1 });
	feedback(hub, id, "none");
	expect(stats(hub)[0]).toMatchObject({ good: 0, bad: 0 });
	expect(feedback(hub, 999, "up")).toBe(false);
});

test("old evidence fades, and taking back an old thumb takes back only what is left of it", async () => {
	let now = new Date("2026-01-01T00:00:00Z");
	const { hub } = testHub({ now: () => now });
	addModel(hub, "cloud/good");
	const { last } = await collect(dispatch(hub, ask("hello", { kind: "code" })));
	const id = last.type === "done" ? last.ledger : 0;
	feedback(hub, id, "down");
	now = new Date("2026-02-15T00:00:00Z"); // 45 days
	expect(gather(hub, ask("x"), "code", "auto").models[0]!.stats.bad).toBeCloseTo(0.5);
	feedback(hub, id, "none");
	expect(stats(hub)[0]!.bad).toBeCloseTo(0);
});

test("a landed task credits the models that worked on it, by their share", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/a");
	addModel(hub, "cloud/b");
	const step = (model: string) => collect(dispatch(hub, ask("go", { model, kind: "agent", thread: "run1" })));
	await step("cloud/a");
	await step("cloud/b");
	await step("cloud/b");
	await step("cloud/b");
	outcome(hub, "run1", "landed");
	expect(stats(hub).map((row) => [row.model, row.good])).toEqual([
		["cloud/a", 0.5],
		["cloud/b", 1.5],
	]);
	outcome(hub, "run1", "failed");
	expect(stats(hub).map((row) => [row.good, row.bad])).toEqual([
		[0, 0.375],
		[0, 1.125],
	]);
});

test("a model that failed rests, longer each time, and an answer or a new key ends it", async () => {
	let now = new Date("2026-01-05T12:00:00Z");
	const { hub } = testHub({ now: () => now });
	const model = { id: "cloud/flaky", provider: "cloud" };
	addModel(hub, "cloud/flaky", { tier: 3 });
	addModel(hub, "cloud/good", { tier: 1 });
	await collect(dispatch(hub, ask("fail:overloaded", { kind: "hard" })));
	expect(restUntil(hub, model)).toBe("2026-01-05T12:00:15.000Z");
	const second = await collect(dispatch(hub, ask("hello", { kind: "hard" })));
	expect(second.last).toMatchObject({ type: "done", model: "cloud/good" });
	failed(hub, model, new ProviderError("overloaded", "Busy."));
	expect(restUntil(hub, model)).toBe("2026-01-05T12:00:30.000Z");
	now = new Date("2026-01-05T12:01:00Z");
	expect(restUntil(hub, model)).toBeNull();
	await collect(dispatch(hub, ask("hello", { kind: "hard" })));
	failed(hub, model, new ProviderError("overloaded", "Busy."));
	expect(restUntil(hub, model)).toBe("2026-01-05T12:01:15.000Z");
	// The provider's own time, and the whole provider when the key is refused.
	failed(hub, model, new ProviderError("rate_limit", "Slow down.", new Date("2026-01-05T12:09:00Z")));
	expect(restUntil(hub, model)).toBe("2026-01-05T12:09:00.000Z");
	failed(hub, model, new ProviderError("auth", "No."));
	expect(restUntil(hub, { id: "cloud/good", provider: "cloud" })).not.toBeNull();
	wake(hub, "cloud");
	expect(restUntil(hub, model)).toBeNull();
	// The request's own fault says nothing about the model.
	failed(hub, model, new ProviderError("bad_request", "No."));
	expect(restUntil(hub, model)).toBeNull();
});

test("knows the conversation's last model and how much of it is still cached", async () => {
	let now = new Date("2026-01-05T12:00:00Z");
	const { hub } = testHub({ now: () => now });
	addModel(hub, "cloud/good");
	await collect(dispatch(hub, ask("hello", { thread: "c1" })));
	const last = () => gather(hub, ask("more", { thread: "c1" }), "quick", "auto").last;
	expect(last()).toEqual({ model: "cloud/good", cached: 10 });
	now = new Date("2026-01-05T12:06:00Z");
	expect(last()).toEqual({ model: "cloud/good", cached: 0 });
	expect(gather(hub, ask("more", { thread: "c2" }), "quick", "auto").last).toBeNull();
});

test("asks a model for no more than it can write", async () => {
	const { hub, calls } = testHub();
	addModel(hub, "cloud/good", { maxOutput: 4_000 });
	await collect(dispatch(hub, ask("hello", { maxOutput: 32_000 })));
	expect(calls[0]!.maxOutput).toBe(4_000);
});

test("is quick with 200 models and a full ledger", async () => {
	const { hub } = testHub();
	hub.db.tx(() => {
		for (let index = 0; index < 200; index++) {
			addModel(hub, `cloud/m${index}`);
			hub.db.run(
				"INSERT INTO route_stats (model, kind, good, bad, updated_at) VALUES (?, 'code', 5, 2, ?)",
				`cloud/m${index}`,
				hub.now().toISOString(),
			);
			for (let row = 0; row < 50; row++)
				hub.db.run(
					`INSERT INTO ledger (at, model, provider, who_type, who_id, output, first_ms, total_ms, status)
					VALUES (?, ?, 'cloud', 'chat', 'x', 100, ?, ?, 'ok')`,
					new Date(row * 1000).toISOString(),
					`cloud/m${index}`,
					200 + row,
					2_200 + row,
				);
		}
		// Off, as a catalog leaves them.
		for (let index = 0; index < 500; index++) addModel(hub, `cloud/off${index}`, { enabled: false });
	});
	const request = ask("Write a function that adds two numbers");
	const facts = gather(hub, request, "code", "auto");
	expect(facts.models).toHaveLength(200);
	// The last 20 of 50 rows: 230 to 249.
	expect(facts.models[0]!.speed).toEqual({ firstMs: 240, perSecond: 50 });
	const times = Array.from({ length: 20 }, () => {
		const started = performance.now();
		choose(gather(hub, request, "code", "auto"));
		return performance.now() - started;
	}).sort((a, b) => a - b);
	// Measured at 4 ms. Generous, because tests share a machine.
	expect(times[10]!).toBeLessThan(40);
	expect(JSON.stringify(choose(facts)).length).toBeLessThan(10_000);
});

test("the routes: preview sends nothing, feedback is checked, a decision shows every call", async () => {
	const { hub, calls, call } = await testApp();
	addModel(hub, "cloud/flaky", { tier: 3 });
	addModel(hub, "cloud/good", { tier: 1 });
	const preview = await call("/api/routing/preview", { json: { text: "Prove that 2 is prime" } });
	expect(await preview.json()).toMatchObject({ kind: "hard", chosen: "cloud/flaky" });
	const closed = await call("/api/routing/preview", { json: { text: "hi", private: true } });
	expect(await closed.json()).toMatchObject({ chosen: null, why: expect.stringMatching(/no local model/) });
	expect(calls).toHaveLength(0);

	const { all } = await collect(dispatch(hub, ask("fail:timeout", { kind: "hard" })));
	const routed = all.find((event) => event.type === "routed")!;
	const found = await call(`/api/routing/${routed.decision.id}`);
	expect(await found.json()).toMatchObject({
		decision: { id: routed.decision.id, kind: "hard" },
		calls: [
			{ model: "cloud/flaky", status: "error" },
			{ model: "cloud/good", status: "ok" },
		],
	});
	expect((await call("/api/routing/nope")).status).toBe(404);
	expect((await call("/api/routing/feedback", { json: { ledger: 2, signal: "up" } })).status).toBe(200);
	expect((await call("/api/routing/feedback", { json: { ledger: 99, signal: "up" } })).status).toBe(404);
	expect((await call("/api/routing/feedback", { json: { ledger: 2, signal: "great" } })).status).toBe(400);
});
