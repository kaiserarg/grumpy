import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { openHub } from "../../src/server/hub.ts";
import type { AdapterEvent, Call } from "../../src/server/providers/adapter.ts";
import { models } from "../../src/server/providers/models.ts";
import { estimate } from "../../src/server/quota/estimate.ts";
import { hold, settleHolds } from "../../src/server/quota/holds.ts";
import { modeFor, setMode } from "../../src/server/quota/mode.ts";
import {
	addQuota,
	checkQuotas,
	quotaFor,
	quotaOfSource,
	quotas,
	reported,
} from "../../src/server/quota/quotas.ts";
import type { RunEvent, RunRequest } from "../../src/shared/llm.ts";
import { NewQuota, type QuotaList, type QuotaState, type Suggestion } from "../../src/shared/quota.ts";
import { addModel, collect, testApp, testHub, user } from "./helpers.ts";

const who = { type: "chat", id: "c1" } as const;
const ask = (more: Partial<RunRequest> = {}): RunRequest => ({
	model: "auto",
	messages: [user("hello")],
	who,
	...more,
});

function clock(start = "2026-12-23T12:00:00.000Z") {
	let now = Date.parse(start);
	return {
		now: () => new Date(now),
		ahead: (hours: number) => {
			now += hours * 3_600_000;
		},
	};
}
type Hub = ReturnType<typeof testHub>["hub"];
function quotaHub(script?: Parameters<typeof testHub>[0]) {
	const time = clock();
	const { hub, calls } = testHub({ now: time.now, ...script });
	hub.db.set("time_zone", "Europe/Stockholm");
	const limit = (quota: Omit<NewQuota, "scope"> & { scope?: NewQuota["scope"] }) =>
		addQuota(hub, NewQuota.parse({ scope: { type: "all" }, ...quota }));
	return { hub, calls, time, limit };
}
let ref = 0;
function used(hub: Hub, hoursAgo: number, row: Record<string, string | number> = {}) {
	const all = {
		at: new Date(hub.now().getTime() - hoursAgo * 3_600_000).toISOString(),
		source: "hub",
		source_ref: `r${ref++}`,
		model: "cloud/good",
		provider: "cloud",
		who_type: "chat",
		who_id: "c1",
		input: 100,
		cost: 1,
		status: "ok",
		...row,
	};
	const keys = Object.keys(all);
	hub.db.run(
		`INSERT INTO ledger (${keys.join()}) VALUES (${keys.map(() => "?").join()})`,
		...Object.values(all),
	);
}

test("ten requests at once can't all slip under a hard limit", async () => {
	const { hub, calls, limit } = quotaHub();
	addModel(hub, "cloud/good");
	limit({ unit: "requests", amount: 3, span: "day" });
	const ends = await Promise.all(Array.from({ length: 10 }, () => collect(dispatch(hub, ask()))));
	expect(ends.filter((end) => end.last.type === "done")).toHaveLength(3);
	expect(calls).toHaveLength(3);
	expect(ends.find((end) => end.last.type === "error")!.last).toMatchObject({ code: "quota" });
	expect(quotas(hub)[0]).toMatchObject({ used: 3, held: 0, left: 0 });
	const { last } = await collect(dispatch(hub, ask()));
	expect(last).toEqual({
		type: "error",
		code: "quota",
		message: "The limit on everything (3 requests a day) is used up. It resets tomorrow at 00:00.",
		retryAt: "2026-12-23T23:00:00.000Z",
	});
});

test("a failure gives its room back, and one that stops midway is counted as an estimate", async () => {
	const { hub, limit } = quotaHub();
	addModel(hub, "cloud/flaky");
	limit({ unit: "tokens", amount: 100_000, span: "day" });
	await collect(dispatch(hub, ask({ messages: [user("fail:timeout")] })));
	expect(quotas(hub)[0]).toMatchObject({ used: 0, held: 0 });

	for await (const event of dispatch(hub, ask({ messages: [user("slow")] }))) {
		if (event.type !== "text") continue;
		expect(quotas(hub)[0]!.held).toBeGreaterThan(1000);
		break; // the reader walks away
	}
	const [quota] = quotas(hub);
	expect(quota!.held).toBe(0);
	expect(quota!.used).toBeGreaterThan(0);
	expect(hub.db.get("SELECT status FROM ledger ORDER BY id DESC LIMIT 1")).toEqual({ status: "stopped" });
});

test("a request that was running when the hub died is written down, and holds nothing after", async () => {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const first = openHub({ home });
	first.db.run(
		"INSERT INTO providers (id, name, protocol, base_url) VALUES ('cloud', 'Cloud', 'openai', 'http://127.0.0.1:1')",
	);
	addModel(first, "cloud/good");
	addQuota(first, NewQuota.parse({ scope: { type: "all" }, unit: "dollars", amount: 5, span: "month" }));
	expect(hold(first, ask(), models(first)[0]!, { kind: "quick", mode: "auto" })).toHaveProperty("id");
	await first.close();

	const second = openHub({ home });
	settleHolds(second);
	const [quota] = quotas(second);
	expect(quota!.held).toBe(0);
	expect(quota!.used).toBeGreaterThan(0);
	settleHolds(second);
	expect(quotas(second)[0]!.used).toBe(quota!.used);
	await second.close();
});

test("when the money is gone, a model that costs nothing goes on", async () => {
	const { hub, limit } = quotaHub();
	addModel(hub, "cloud/good", { tier: 3 });
	addModel(hub, "home/small", { tier: 1, price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
	limit({ label: "Budget", unit: "dollars", amount: 2, span: "month" });
	used(hub, 1, { cost: 2 });
	expect((await collect(dispatch(hub, ask()))).last).toMatchObject({ type: "done", model: "home/small" });
	const { last } = await collect(dispatch(hub, ask({ model: "cloud/good" })));
	expect(last).toMatchObject({
		code: "quota",
		message: "“Budget” ($2 a month) is used up. It resets 1 January at 00:00.",
	});
});

test("refuses what doesn't fit any more, and a price nobody knows", () => {
	const { hub, limit } = quotaHub();
	addModel(hub, "cloud/good");
	addModel(hub, "cloud/unpriced", {
		price: { input: null, output: null, cacheRead: null, cacheWrite: null },
	});
	limit({ unit: "dollars", amount: 1, span: "day" });
	used(hub, 1, { cost: 0.5 });
	const big = ask({ messages: [user("x".repeat(4_000_000))] });
	const found = quotaFor(hub, big, models(hub));
	expect(found.get("cloud/good")!.out).toBe(
		"The limit on everything ($1 a day) has $0.50 left, and this needs about $1.26. It resets tomorrow at 00:00.",
	);
	expect(found.get("cloud/unpriced")!.out).toMatch(/^Its price isn't known/);
	expect(quotaFor(hub, ask(), models(hub)).get("cloud/good")!.out).toBeNull();
});

test("a rolling window says when there is room again", () => {
	const { hub, limit, time } = quotaHub();
	addModel(hub, "cloud/good");
	limit({ unit: "requests", amount: 3, span: "5h" });
	for (const hours of [4, 3, 2]) used(hub, hours);
	expect(quotaFor(hub, ask(), models(hub)).get("cloud/good")!.out).toBe(
		"The limit on everything (3 requests per 5 hours) is used up. There is room again at 14:00.",
	);
	time.ahead(1.01);
	expect(quotaFor(hub, ask(), models(hub)).get("cloud/good")!.out).toBeNull();
});

test("counts what its scope says, across the edge of a window", () => {
	const { hub, limit } = quotaHub();
	addModel(hub, "cloud/good");
	hub.db.run(
		"INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'Shop', '/tmp/shop', '2026-01-01T00:00:00.000Z')",
	);
	hub.db.run(
		"INSERT INTO apps (id, name, key_hash, key_hint, created_at) VALUES ('a1', 'Editor', 'h', 'x', '2026-01-01T00:00:00.000Z')",
	);
	const count = (quota: Parameters<typeof limit>[0]) => limit(quota).used;
	used(hub, 12.9, { cost: 3 }); // 00:06 in Stockholm
	used(hub, 13.1, { cost: 100 }); // 23:54 the day before
	used(hub, 1, { source: "claude-code", paid: 0, cost: 40, project: "p1", cache_read: 9999, cache_write: 7 });
	used(hub, 1, { who_type: "app", who_id: "a1", cost: 2 });
	used(hub, 1, { status: "error", input: 0, cost: 0 });
	expect(count({ unit: "dollars", amount: 9, span: "day" })).toBe(5); // a plan's dollars weren't paid
	expect(count({ unit: "requests", amount: 9, span: "day" })).toBe(3);
	expect(
		count({ scope: { type: "source", id: "claude-code" }, unit: "dollars", amount: 9, span: "day" }),
	).toBe(40);
	expect(count({ scope: { type: "source", id: "claude-code" }, unit: "tokens", amount: 9, span: "5h" })).toBe(
		107,
	);
	expect(count({ scope: { type: "provider", id: "cloud" }, unit: "requests", amount: 9, span: "day" })).toBe(
		2,
	);
	expect(count({ scope: { type: "app", id: "a1" }, unit: "dollars", amount: 9, span: "day" })).toBe(2);
	expect(count({ scope: { type: "project", id: "p1" }, unit: "tokens", amount: 9, span: "month" })).toBe(107);
	expect(quotaOfSource(hub, "claude-code").out).toMatch(/^The limit on Claude Code/);
	expect(quotaOfSource(hub, "codex")).toMatchObject({ pressure: 0, out: null });
	// An app's limit isn't another caller's.
	const limits = hub.db.all<{ id: string }>("SELECT id FROM quotas WHERE scope_type <> 'app'");
	for (const { id } of limits) hub.db.run("DELETE FROM quotas WHERE id = ?", id);
	hub.db.run("UPDATE quotas SET amount = 1");
	expect(quotaFor(hub, ask(), models(hub)).size).toBe(0);
	expect(
		quotaFor(hub, ask({ who: { type: "app", id: "a1" } }), models(hub)).get("cloud/good")!.out,
	).toBeTruthy();
});

test("the hourly sums stay right when rows are ignored, changed and removed", () => {
	const { hub } = testHub();
	const add = (how: string, input: number, end = "") =>
		hub.db.run(
			`INSERT ${how} INTO ledger (at, source, source_ref, model, provider, who_type, who_id, input, cost, status)
			VALUES ('2026-12-23T10:30:00.000Z', 'codex', 'same', 'm', 'p', 'task', 't', ?, 1, 'ok') ${end}`,
			input,
		);
	add("", 5);
	add("OR IGNORE", 5);
	hub.db.run(
		`INSERT OR IGNORE INTO ledger (at, source, source_ref, model, provider, who_type, who_id, input, status)
		VALUES ('2026-12-23T10:40:00.000Z', 'codex', 'other', 'm', 'p', 'task', 't', 3, 'ok')`,
	);
	add("", 9, "ON CONFLICT (source, source_ref) DO UPDATE SET input = excluded.input");
	const hour = () => hub.db.get("SELECT requests, input, cost FROM usage_hours WHERE hour = '2026-12-23T10'");
	expect(hour()).toEqual({ requests: 2, input: 12, cost: 1 });
	hub.db.run("DELETE FROM ledger WHERE source_ref = 'same'");
	expect(hour()).toEqual({ requests: 1, input: 3, cost: 0 });
	expect(() => hub.db.run("UPDATE ledger SET at = '2026-12-24T10:30:00.000Z'")).toThrow(/another hour/);
});

test("running out before the reset raises pressure; a lot left shortly before it is spare", () => {
	const { hub, limit, time } = quotaHub();
	addModel(hub, "cloud/good");
	const { id } = limit({ unit: "tokens", amount: 10_000, span: "week" }); // Wednesday 13:00
	for (let hours = 1; hours < 60; hours++) used(hub, hours, { input: 120 });
	const of = () => quotaFor(hub, ask(), models(hub)).get("cloud/good")!;
	expect(of().pressure).toBeGreaterThan(0.5);
	expect(of()).toMatchObject({ spare: false, out: null });
	expect(quotas(hub)[0]!.words).toMatch(
		/^At this rate it runs out (tomorrow|Friday) at \d\d:\d\d, and it only resets Monday at 00:00\.$/,
	);
	hub.db.run("UPDATE quotas SET amount = 100000 WHERE id = ?", id);
	expect(of()).toMatchObject({ pressure: 0, spare: false });
	time.ahead(84); // Sunday
	expect(of()).toMatchObject({ pressure: 0, spare: true });
	hub.db.run("UPDATE quotas SET unit = 'dollars' WHERE id = ?", id); // money that isn't spent isn't lost
	expect(of().spare).toBe(false);
});

test("a soft limit lets requests through and warns once a window", async () => {
	const { hub, limit, time } = quotaHub();
	addModel(hub, "cloud/good");
	limit({ unit: "requests", amount: 1, span: "day", hard: false });
	const warnings: unknown[] = [];
	hub.bus.listen((event) => {
		if (event.topic === "quotas" && event.data) warnings.push(event.data);
	});
	for (let i = 0; i < 3; i++)
		expect((await collect(dispatch(hub, ask()))).last).toMatchObject({ type: "done" });
	expect(warnings).toEqual([
		{
			warning: "The limit on everything (1 request a day) is used up. It resets tomorrow at 00:00.",
			hard: false,
		},
	]);
	time.ahead(24);
	checkQuotas(hub);
	expect(warnings).toHaveLength(1);
	await collect(dispatch(hub, ask()));
	expect(warnings).toHaveLength(2);
});

test("keeps the limits a provider reports, and counts down from them until they reset", async () => {
	const { hub, time } = quotaHub({
		script: () => [
			{
				type: "limits",
				limits: [
					{ unit: "requests", amount: 50, left: 1, reset: "2026-12-23T12:01:00Z", span: "minute" },
					{ unit: "tokens", amount: -1, left: 1, reset: "2026-12-23T12:01:00Z", span: "minute" },
					{ unit: "tokens", amount: 10, left: 1, reset: "soon", span: "minute" },
				],
			},
			{
				type: "done",
				stop: "end",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				message: { role: "assistant", content: [] },
			},
		],
	});
	addModel(hub, "cloud/good");
	await collect(dispatch(hub, ask()));
	// The request that brought the headers is in their count already.
	expect(quotas(hub)).toMatchObject([{ reported: true, about: "cloud/good", used: 49, left: 1 }]);
	time.ahead(1 / 3600);
	hold(hub, ask(), models(hub)[0]!, { kind: "quick", mode: "auto" });
	expect(quotaFor(hub, ask(), models(hub)).get("cloud/good")).toMatchObject({
		out: "cloud/good has reached its provider's limit of 50 requests a minute. It resets at 13:01.",
		resetsAt: "2026-12-23T12:01:00.000Z",
	});
	time.ahead(1 / 60);
	expect(quotaFor(hub, ask(), models(hub)).get("cloud/good")!.out).toBeNull();
	reported(hub, "cloud", "cloud/good", []);
	expect(quotas(hub)).toHaveLength(1);
});

test("mode: the request's, its app's, its project's, the hub's", () => {
	const { hub } = testHub();
	hub.db.run(
		"INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'Shop', '/tmp/shop', '2026-01-01T00:00:00.000Z')",
	);
	const task = { type: "task", id: "1", project: "p1" } as const;
	expect(modeFor(hub, { who: task })).toBe("auto");
	setMode(hub, "thrifty");
	expect(setMode(hub, "best", { type: "project", id: "p1" })).toBe(true);
	expect(modeFor(hub, { who: task })).toBe("best");
	expect(modeFor(hub, { who })).toBe("thrifty");
	expect(modeFor(hub, { who: task, mode: "local" })).toBe("local");
	setMode(hub, null, { type: "project", id: "p1" });
	expect(modeFor(hub, { who: task })).toBe("thrifty");
	expect(setMode(hub, "best", { type: "app", id: "gone" })).toBe(false);
});

test("the routes: add, change, remove, suggest, mode", async () => {
	const { hub, call } = await testApp();
	const quota = { scope: { type: "all" }, unit: "dollars", amount: 20, span: "month" };
	const added = (await (await call("/api/quotas", { json: quota })).json()) as QuotaState;
	expect(added).toMatchObject({ label: "$20 a month", about: "everything", hard: true, used: 0 });
	const refused = async (json: unknown, status: number, error: RegExp) => {
		const answer = await call("/api/quotas", { json });
		expect([answer.status, ((await answer.json()) as { error: string }).error]).toEqual([
			status,
			expect.stringMatching(error),
		]);
	};
	await refused({ ...quota, amount: 0 }, 400, /above zero/);
	await refused({ ...quota, scope: { type: "provider", id: "nobody" } }, 409, /no such provider/);

	const path = `/api/quotas/${added.id}`;
	const changed = await call(path, {
		method: "PATCH",
		json: { amount: 30, resetsAt: "2026-12-05T09:00:00+01:00" },
	});
	expect(await changed.json()).toMatchObject({ amount: 30, resetsAt: "2026-12-05T08:00:00.000Z" });
	const renamed = await call(path, { method: "PATCH", json: { label: "Budget" } });
	expect(await renamed.json()).toMatchObject({
		amount: 30,
		label: "Budget",
		resetsAt: "2026-12-05T08:00:00.000Z",
	});

	reported(hub, "cloud", "cloud/x", [
		{ unit: "requests", amount: 5, left: 5, reset: "2036-01-01T00:00:00Z", span: "day" },
	]);
	const theirs = "/api/quotas/reported:cloud%2Fx:requests:day";
	expect((await call(theirs, { method: "DELETE" })).status).toBe(409);
	expect((await call(theirs, { method: "PATCH", json: { amount: 9 } })).status).toBe(409);
	expect(await (await call(theirs, { method: "PATCH", json: { enabled: false } })).json()).toMatchObject({
		enabled: false,
		words: "Turned off.",
	});

	expect((await call(path, { method: "DELETE" })).status).toBe(200);
	expect((await call(path, { method: "DELETE" })).status).toBe(404);

	used(hub, 1, { source: "claude-code", input: 700 });
	used(hub, 3, { source: "claude-code", input: 500 });
	used(hub, 30, { source: "claude-code", input: 900 });
	const drafts = (await (await call("/api/quotas/suggest?plan=claude")).json()) as Suggestion[];
	expect(drafts.map(({ span, amount, most }) => ({ span, amount, most }))).toEqual([
		{ span: "5h", amount: null, most: 1200 },
		{ span: "week", amount: null, most: 2100 },
	]);
	expect((await call("/api/quotas/suggest")).status).toBe(400);

	expect((await call("/api/quotas/mode", { method: "PUT", json: { mode: null } })).status).toBe(400);
	await call("/api/quotas/mode", { method: "PUT", json: { mode: "thrifty" } });
	expect(((await (await call("/api/quotas")).json()) as QuotaList).mode).toBe("thrifty");
	expect((await call("/api/quotas/mode?type=project&id=gone")).status).toBe(404);
});

test("a month of heavy use is read in a few milliseconds", () => {
	const { hub, limit } = quotaHub();
	for (let i = 0; i < 200; i++) addModel(hub, `cloud/m${i}`);
	hub.db.tx(() => {
		for (let i = 0; i < 40_000; i++)
			used(hub, (i % 700) + 0.5, { model: `cloud/m${i % 200}`, cost: 0.001, project: `p${i % 5}` });
	});
	for (const span of ["5h", "day", "week", "month"] as const) limit({ unit: "tokens", amount: 1e9, span });
	const known = models(hub);
	quotaFor(hub, ask(), known);
	const times = Array.from({ length: 9 }, () => {
		const started = process.cpuUsage();
		quotaFor(hub, ask(), known);
		return process.cpuUsage(started).user / 1000;
	}).sort((a, b) => a - b);
	console.log(`quotaFor, 4 quotas, 200 models, 40,000 rows: ${times[4]!.toFixed(1)} ms`);
	expect(times[4]).toBeLessThan(100); // far above what it takes, for a busy machine
});

/** A cloud that writes `write` characters one word at a time, or thinks them without showing it, and counts exactly. */
function writer(write: number, hidden = false) {
	const seen = { most: 0 };
	const script = async function* (call: Call): AsyncGenerator<AdapterEvent> {
		const input = estimate(call).input;
		seen.most = Math.max(seen.most, call.maxOutput ?? 0);
		const tokens = Math.min(write / 4, call.maxOutput ?? Number.POSITIVE_INFINITY);
		if (!hidden)
			for (let at = 0; at < tokens; at += 10) {
				yield { type: "text", text: "x".repeat(40) };
				await new Promise((resolve) => setImmediate(resolve));
			}
		yield {
			type: "done",
			stop: tokens < write / 4 ? "length" : "end",
			usage: { input, output: tokens, cacheRead: 0, cacheWrite: 0 },
			message: { role: "assistant", content: [] },
		};
	};
	return { seen, script };
}

test.each([
	[1, 0.05],
	[12, 0.05],
	[12, 0.02],
	[40, 0.3],
])("%i long answers at once stay under a hard limit of $%d", async (many, amount) => {
	// Each would cost 4 cents.
	const { hub, limit } = quotaHub({ script: writer(32_000).script });
	addModel(hub, "cloud/good", { maxOutput: 100_000 });
	limit({ unit: "dollars", amount, span: "month" });
	let most = 0;
	const ends = await Promise.all(
		Array.from({ length: many }, async () => {
			let last: RunEvent | undefined;
			let seen = 0;
			for await (const event of dispatch(hub, ask())) {
				last = event;
				if (seen++ % 40) continue; // looking takes longer than writing
				const [{ used, held } = { used: 0, held: 0 }] = quotas(hub);
				most = Math.max(most, used + held);
			}
			return last!;
		}),
	);
	const [quota] = quotas(hub);
	expect(quota!.held).toBe(0);
	expect(most).toBeLessThanOrEqual(amount + 1e-9);
	expect(quota!.used).toBeLessThanOrEqual(amount + 1e-9);
	// And the room there was got used, not left over by caution.
	expect(quota!.used).toBeGreaterThan(Math.min(amount, many * 0.04) * 0.75);
	for (const end of ends) if (end.type === "error") expect(end).toMatchObject({ code: "quota" });
});

test("an answer that reaches a hard limit stops there and says so; a soft one lets it go on", async () => {
	const { hub, limit } = quotaHub({ script: writer(40_000).script });
	addModel(hub, "cloud/good", { maxOutput: 5000 });
	limit({ label: "Budget", unit: "tokens", amount: 3000, span: "day" });
	const { last } = await collect(dispatch(hub, ask()));
	expect(last).toMatchObject({
		type: "error",
		code: "quota",
		message:
			"“Budget” (3,000 tokens a day) is used up. It resets tomorrow at 00:00. This answer was stopped there.",
		retryAt: "2026-12-23T23:00:00.000Z",
	});
	expect(quotas(hub)[0]!.used).toBeGreaterThan(2900);
	hub.db.run("UPDATE quotas SET hard = 0");
	expect((await collect(dispatch(hub, ask()))).last).toMatchObject({ type: "done", stop: "end" });
});

test("thinking that nobody sees gets no more room than there is", async () => {
	const { seen, script } = writer(400_000, true);
	const { hub, limit } = quotaHub({ script });
	addModel(hub, "cloud/good", { maxOutput: 100_000 });
	limit({ unit: "dollars", amount: 0.1, span: "month" });
	const { last } = await collect(dispatch(hub, ask()));
	expect(last).toMatchObject({ type: "done", stop: "length", note: expect.stringContaining("cut short") });
	expect(seen.most).toBeLessThanOrEqual(20_000);
	expect(quotas(hub)[0]!.used).toBeLessThanOrEqual(0.1);
});

test("a long prompt is held at its higher price", () => {
	const { hub, limit } = quotaHub();
	const longPrice = [{ over: 1000, input: 100, output: 500, cacheRead: 10, cacheWrite: 125 }];
	addModel(hub, "cloud/good", { longPrice });
	limit({ unit: "dollars", amount: 0.5, span: "month" });
	const out = (text: string) =>
		quotaFor(hub, ask({ messages: [user(text)], maxOutput: 10 }), models(hub)).get("cloud/good")!.out;
	expect(out("x".repeat(4000))).toBeNull();
	expect(out("x".repeat(16_004))).toMatch("this needs about $0.51");
});
