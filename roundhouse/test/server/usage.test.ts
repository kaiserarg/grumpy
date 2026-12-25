import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { addQuota, quotas } from "../../src/server/quota/quotas.ts";
import { before, overTime, requests, rightNow, spent, totals } from "../../src/server/quota/report.ts";
import { NewQuota } from "../../src/shared/quota.ts";
import type { RequestDetail, Requests, Totals, UsageOverTime } from "../../src/shared/usage.ts";
import { addModel, collect, testApp, user } from "./helpers.ts";

const now = () => new Date("2026-12-23T12:20:00.000Z");
type Hub = Awaited<ReturnType<typeof testApp>>["hub"];
function row(hub: Hub, at: string, more: Record<string, string | number> = {}) {
	const all = {
		at,
		model: "cloud/good",
		provider: "cloud",
		who_type: "chat",
		who_id: "c",
		status: "ok",
		...more,
	};
	hub.db.run(
		`INSERT INTO ledger (${Object.keys(all).join()}) VALUES (${Object.keys(all)
			.map(() => "?")
			.join()})`,
		...Object.values(all),
	);
}

test("use falls in the right column on the person's calendar, and a plan's dollars stay apart", async () => {
	const { hub, call } = await testApp({ now });
	hub.db.set("time_zone", "Europe/Stockholm");
	addModel(hub, "cloud/good", { label: "Good" });
	row(hub, "2026-12-22T22:30:00.000Z", { cost: 1 }); // 23:30 the day before
	row(hub, "2026-12-22T23:30:00.000Z", { cost: 2 }); // 00:30 today
	row(hub, "2026-12-01T12:00:00.000Z", { cost: 50 }); // not this week
	row(hub, "2026-12-23T11:00:00.000Z", {
		cost: 9,
		paid: 0,
		source: "claude-code",
		source_ref: "1",
		model: "x",
	});
	const get = async (query: string) =>
		(await (await call(`/api/usage/over-time?${query}`)).json()) as UsageOverTime & { totals: Totals };
	const week = await get("range=week&measure=paid");
	expect(week.edges).toHaveLength(8);
	expect(week.edges.at(-1)).toBe("2026-12-23T23:00:00.000Z");
	expect(week.groups).toEqual([{ key: "cloud/good", name: "Good", values: [0, 0, 0, 0, 0, 1, 2], total: 3 }]);
	expect(week.totals).toMatchObject({ paid: 3, covered: 9, requests: 3 });
	expect((await get("range=week&measure=covered&by=who")).groups).toMatchObject([
		{ name: "Claude Code", total: 9 },
	]);
	expect((await get("range=day&measure=requests")).edges).toHaveLength(25);
	expect((await get("range=year")).edges[0]).toBe("2025-12-31T23:00:00.000Z");
	expect((await call("/api/usage/over-time?by=height")).status).toBe(400);
});

test("small groups are put together, and nothing is lost", async () => {
	const { hub } = await testApp({ now });
	for (let i = 1; i <= 8; i++) row(hub, "2026-12-23T11:00:00.000Z", { model: `cloud/m${i}`, input: i });
	const { groups, total } = overTime(hub, "day", "model", "tokens");
	expect(groups.map(({ key, total }) => [key, total])).toEqual([
		["cloud/m8", 8],
		["cloud/m7", 7],
		["cloud/m6", 6],
		["cloud/m5", 5],
		[null, 10],
	]);
	expect(total).toBe(36);
});

test("the time before is as long as what has passed, and isn't made up when the hub is younger", async () => {
	const { hub } = await testApp({ now });
	hub.db.set("time_zone", "UTC");
	// This week is six days and 12:20 so far, from the 17th. As long before that starts on the 10th at 11:40.
	row(hub, "2026-12-17T00:00:00.000Z", { cost: 1 });
	row(hub, "2026-12-16T23:59:00.000Z", { cost: 2 });
	expect(before(hub, "week")).toBeNull();
	row(hub, "2026-12-10T11:45:00.000Z", { cost: 4 });
	row(hub, "2026-12-10T11:35:00.000Z", { cost: 8 });
	expect(totals(hub, "week").paid).toBe(1);
	expect(before(hub, "week")).toMatchObject({ paid: 6, requests: 2 });
	expect(before(hub, "month")).toBeNull();
});

test("what it was spent on lists every group, also by kind of work", async () => {
	const { hub } = await testApp({ now });
	for (let i = 1; i <= 8; i++) row(hub, "2026-12-23T11:00:00.000Z", { model: `cloud/m${i}`, input: i });
	expect(spent(hub, "day", "model", "tokens").map((one) => one.tokens)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
	row(hub, "2026-12-23T11:00:00.000Z", { kind: "code", cost: 3, input: 50 });
	row(hub, "2026-12-23T11:00:00.000Z", { kind: "code", cost: 2, paid: 0, input: 50 });
	row(hub, "2026-12-23T11:00:00.000Z", { kind: "code", status: "error" });
	expect(spent(hub, "week", "kind", "paid")).toEqual([
		{ key: "code", name: "Code", paid: 3, covered: 2, tokens: 100, requests: 2, unpriced: 0 },
		{ key: "", name: "Not known", paid: 0, covered: 0, tokens: 36, requests: 8, unpriced: 0 },
	]);
	const { groups, total } = overTime(hub, "week", "kind", "tokens");
	expect(groups.map(({ name, total }) => [name, total])).toEqual([
		["Code", 100],
		["Not known", 36],
	]);
	expect(total).toBe(totals(hub, "week").input);
});

test("requests come newest first, page by page, each once, also when many share a moment", async () => {
	const { hub, call } = await testApp({ now });
	for (let i = 0; i < 120; i++)
		row(hub, `2026-12-23T1${i % 2}:00:00.000Z`, { status: i % 3 ? "ok" : "error" });
	const seen: number[] = [];
	let before = "";
	do {
		const page = (await (await call(`/api/usage/requests?before=${before}`)).json()) as Requests;
		seen.push(...page.rows.map((one) => one.id));
		before = page.next ?? "";
	} while (before);
	expect(seen).toHaveLength(120);
	expect(new Set(seen).size).toBe(120);
	expect(requests(hub, { status: "error" }, null, 50).rows).toHaveLength(40);
	expect((await call("/api/usage/requests?status=odd")).status).toBe(400);
});

test("a request opens to how it was routed", async () => {
	const { hub, call } = await testApp({ now });
	addModel(hub, "cloud/good", { label: "Good" });
	await collect(dispatch(hub, { model: "auto", messages: [user("hi")], who: { type: "chat", id: "c" } }));
	const detail = (await (await call("/api/usage/requests/1")).json()) as RequestDetail;
	expect(detail).toMatchObject({ who: "Chat", modelName: "Good", decision: { chosen: "cloud/good" } });
	expect(detail.names).toEqual({ "cloud/good": "Good" });
	expect((await call("/api/usage/requests/99")).status).toBe(404);
});

test("the export can't carry a formula into a spreadsheet", async () => {
	const { hub, call } = await testApp({ now });
	hub.db.run(
		"INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c', 'a, \"b\"', '2026-01-01', '2026-01-01')",
	);
	row(hub, "2026-12-23T11:00:00.000Z", { model: '=HYPERLINK("http://x")', error: "@SUM(1)", cost: 0.5 });
	row(hub, "2026-12-23T10:00:00.000Z", { model: "-2+3", kind: "+1" });
	const answer = await call("/api/usage/export.csv");
	expect(answer.headers.get("content-disposition")).toContain("roundhouse-usage-2026-12-23.csv");
	const lines = (await answer.text()).trim().split("\r\n");
	expect(lines).toHaveLength(3);
	expect(lines[1]).toContain(`"'=HYPERLINK(""http://x"")","Chat: a, ""b"""`);
	expect(lines[1]).toContain(",0.5,yes,,,ok,'@SUM(1)");
	expect(lines[2]).toContain(",'-2+3,");
	expect(lines[2]).toContain(",'+1,");
});

test("the line under the mode says what is happening", async () => {
	const { hub } = await testApp({ now });
	hub.db.set("time_zone", "UTC");
	expect(rightNow(hub)).toEqual({
		mode: "auto",
		line: "Picks the best model for each request.",
		tightest: null,
	});
	addQuota(
		hub,
		NewQuota.parse({ label: "Budget", scope: { type: "all" }, unit: "dollars", amount: 100, span: "month" }),
	);
	expect(rightNow(hub).line).toBe("On pace. The best model for each request.");
	for (let day = 10; day < 23; day++) row(hub, `2026-12-${day}T10:00:00.000Z`, { cost: 6 });
	expect(rightNow(hub).line).toMatch(/^Saving: “Budget” runs out (Saturday|Sunday|Monday) at \d\d:\d\d\.$/);
	row(hub, "2026-12-23T10:00:00.000Z", { cost: 40 });
	expect(rightNow(hub).line).toBe("“Budget” is used up until it resets 1 January at 00:00.");
	hub.db.set("mode", "local");
	expect(rightNow(hub).line).toBe("Nothing leaves this machine.");
});

test("200,000 requests: every question the page asks is answered quickly", { timeout: 60_000 }, async () => {
	const { hub } = await testApp({ now });
	const add = hub.db.raw.prepare(
		"INSERT INTO ledger (at, model, provider, who_type, who_id, status, input, cost) VALUES (?, ?, 'cloud', 'chat', ?, 'ok', 100, 0.01)",
	);
	hub.db.tx(() => {
		for (let i = 0; i < 200_000; i++)
			add.run(new Date(now().getTime() - i * 150_000).toISOString(), `cloud/m${i % 12}`, `c${i % 900}`);
	});
	const times: Record<string, number> = {};
	const time = (name: string, work: () => unknown) => {
		// Processor time, not the clock: other work on the machine shouldn't fail this.
		const started = process.cpuUsage();
		work();
		times[name] = Math.round(process.cpuUsage(started).user / 1000);
	};
	time("year by model", () => overTime(hub, "year", "model", "paid"));
	time("month by who", () => overTime(hub, "month", "who", "tokens"));
	time("year by kind", () => overTime(hub, "year", "kind", "paid"));
	time("year spent by kind", () => spent(hub, "year", "kind", "paid"));
	time("newest 50", () => requests(hub, {}, null, 50));
	time("deep page", () => requests(hub, {}, "2026-03-01T00:00:00.000Z_1", 50));
	time("a filter that finds nothing", () => requests(hub, { status: "error" }, null, 50));
	console.log(times);
	for (const [name, ms] of Object.entries(times)) expect(ms, name).toBeLessThan(500);
});

test.each(["Asia/Kolkata", "Asia/Kathmandu", "Australia/Lord_Howe", "Europe/Stockholm"])(
	"today on the chart is the today a limit counts, in %s",
	async (zone) => {
		const { hub } = await testApp({ now });
		hub.db.set("time_zone", zone);
		const limit = { scope: { type: "all" }, unit: "requests", amount: 9999, span: "day" } as const;
		addQuota(hub, NewQuota.parse(limit));
		for (let minutes = 0; minutes < 60 * 24 * 8; minutes += 10)
			row(hub, new Date(now().getTime() - minutes * 60_000).toISOString(), { who_type: "app", who_id: "a" });
		const [quota] = quotas(hub);
		const { groups, edges } = overTime(hub, "week", "who", "requests");
		expect(edges.at(-2)).toBe(quota!.window.start);
		expect(groups[0]!.values.at(-1)).toBe(quota!.used);
		expect(groups[0]!.values.slice(0, -1)).toEqual(Array(6).fill(144));
		expect(totals(hub, "week").requests).toBe(6 * 144 + quota!.used);
	},
);
