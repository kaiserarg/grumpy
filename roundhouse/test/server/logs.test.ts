// The lines are written by hand after Claude Code's docs and Codex's protocol.rs. None come from a real session.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { chooseLogs, logStates, readLogs } from "../../src/server/quota/logs.ts";
import { addQuota, quotas } from "../../src/server/quota/quotas.ts";
import { NewQuota } from "../../src/shared/quota.ts";
import { addModel, collect, testApp, user } from "./helpers.ts";

async function setup() {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-logs-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
	vi.stubEnv("CODEX_HOME", join(home, "codex"));
	onTestFinished(() => {
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});
	const { hub, call } = await testApp();
	const path = (name: string) => {
		const full = join(home, name);
		mkdirSync(dirname(full), { recursive: true });
		return full;
	};
	const rows = () =>
		hub.db.all<Record<string, string | number>>(
			"SELECT source, model, project, input, output, cache_read, cache_write, cost, paid FROM ledger WHERE source <> 'hub' ORDER BY id",
		);
	const totals = () =>
		hub.db.get(
			"SELECT total(requests) AS requests, total(output) AS output FROM usage_hours WHERE source <> 'hub'",
		);
	return { hub, call, path, rows, totals };
}
const claude = (id: string, output: number, more: object = {}, usage: object = {}) =>
	`${JSON.stringify({
		type: "assistant",
		timestamp: "2026-07-14T10:00:00.000Z",
		sessionId: "s1",
		requestId: `req_${id}`,
		cwd: "/work/shop",
		message: {
			id,
			model: "claude-opus-5-6",
			content: [{ type: "text", text: "SECRET WORDS" }],
			usage: {
				input_tokens: 10,
				output_tokens: output,
				cache_read_input_tokens: 1000,
				cache_creation_input_tokens: 100,
				...usage,
			},
		},
		...more,
	})}\n`;
const FILE = "claude/projects/-work-shop/s1.jsonl";

test("nothing is read before a person said yes", async () => {
	const { hub, path, rows, call } = await setup();
	writeFileSync(path(FILE), claude("m1", 5));
	await readLogs(hub);
	expect(rows()).toEqual([]);
	expect(await (await call("/api/logs")).json()).toMatchObject([
		{ source: "claude-code", on: null, found: true, requests: 0 },
		{ source: "codex", on: null, found: false },
	]);
	await call("/api/logs", { method: "PATCH", json: { "claude-code": true } });
	await readLogs(hub);
	expect(rows()).toHaveLength(1);
	expect(logStates(hub)[0]).toMatchObject({ on: true, requests: 1, reading: null, problem: null });
	const kept = JSON.stringify([hub.db.all("SELECT * FROM ledger"), hub.db.all("SELECT * FROM log_files")]);
	expect(kept).not.toContain("SECRET");
	// And everything can be taken out again.
	await call("/api/logs/claude-code", { method: "DELETE" });
	await readLogs(hub);
	expect(rows()).toEqual([]);
	expect(hub.db.all("SELECT * FROM usage_hours WHERE requests <> 0")).toEqual([]);
	expect((await call("/api/logs/other", { method: "DELETE" })).status).toBe(404);
});

test("a limit on a plan warns when the logs show it was reached, and says when nothing is read", async () => {
	const { hub, path } = await setup();
	const limit = addQuota(
		hub,
		NewQuota.parse({ scope: { type: "source", id: "claude-code" }, unit: "tokens", amount: 50, span: "5h" }),
	);
	expect(limit.words).toMatch("logs aren't read");
	const warnings: unknown[] = [];
	hub.bus.listen((event) => event.topic === "quotas" && event.data && warnings.push(event.data));
	writeFileSync(path(FILE), claude("m1", 5, { timestamp: hub.now().toISOString() }));
	chooseLogs(hub, { "claude-code": true });
	await readLogs(hub);
	expect(warnings).toEqual([{ warning: expect.stringMatching(/^The limit on Claude Code/), hard: true }]);
	expect(quotas(hub)[0]!.words).toMatch(/^Used up\. There is room again/);
});

test("Claude Code: a message counts once, at its fullest, wherever it is repeated", async () => {
	const { hub, path, rows, totals } = await setup();
	hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'Shop', '/work/shop', '')");
	writeFileSync(
		path(FILE),
		[
			'{"type":"user","message":{"content":"\\"usage\\" \\"assistant\\""}}\n',
			claude("m1", 1),
			claude("m1", 40),
			claude("m1", 1),
			"not json at all\n",
			claude(
				"m2",
				7,
				{ cwd: `${hub.home}/worktrees/p1/4/src` },
				{ cache_creation: { ephemeral_1h_input_tokens: 100 } },
			),
			claude("m3", 7, {
				cwd: "/elsewhere",
				message: { id: "m3", model: "<synthetic>", usage: { input_tokens: 0 } },
			}),
			claude("m4", 7, { cwd: "/elsewhere", new_field: { deep: true } }, { input_tokens: "many" }),
		].join(""),
	);
	// The same session, continued in another file, and a helper's own file.
	writeFileSync(path("claude/projects/-work-shop/s2.jsonl"), claude("m1", 40) + claude("m5", 3));
	writeFileSync(path("claude/projects/-work-shop/s1/subagents/agent-a.jsonl"), claude("m6", 3));
	chooseLogs(hub, { "claude-code": true });
	await readLogs(hub);
	const all = rows();
	expect(all).toHaveLength(5);
	expect(totals()).toEqual({ requests: 5, output: 40 + 7 + 7 + 3 + 3 });
	const m1 = all.find((row) => row.output === 40)!;
	expect(m1).toMatchObject({
		model: "anthropic/claude-opus-5-6",
		project: "p1",
		input: 10,
		cache_read: 1000,
		cache_write: 100,
		paid: 0,
	});
	expect(m1.cost).toBeGreaterThan(0);
	expect(all.filter((row) => row.project === "/elsewhere")).toHaveLength(1);
	expect(all.filter((row) => row.project === "p1")).toHaveLength(4);
	const model = "anthropic/claude-opus-5-6";
	const [short, hour] = [
		all.find((r) => r.output === 3)!,
		all.find((r) => r.output === 7 && r.project === "p1")!,
	];
	expect([short.model, hour.model]).toEqual([model, model]);
	// Written for an hour costs more than for five minutes.
	expect(Number(hour.cost)).toBeGreaterThan(Number(short.cost) + 100 * 1e-7);
});

test("goes on where it stopped: half lines, replaced files, a restart", async () => {
	const { hub, path, rows } = await setup();
	chooseLogs(hub, { "claude-code": true });
	const file = path(FILE);
	const line = claude("m2", 9);
	writeFileSync(file, claude("m1", 5) + line.slice(0, 80));
	await readLogs(hub);
	expect(rows()).toHaveLength(1);
	appendFileSync(file, line.slice(80) + claude("m3", 2));
	await readLogs(hub);
	expect(rows().map((row) => row.output)).toEqual([5, 9, 2]);
	const read = hub.db.get<{ read_at: string }>("SELECT read_at FROM log_files");
	await readLogs(hub);
	expect(hub.db.get("SELECT read_at FROM log_files")).toEqual(read);
	// Shorter now: another file under the same name. What it had before stays, and isn't doubled.
	writeFileSync(file, claude("m3", 2) + claude("m4", 1));
	await readLogs(hub);
	expect(rows().map((row) => row.output)).toEqual([5, 9, 2, 1]);
	rmSync(file);
	await readLogs(hub);
	expect(rows()).toHaveLength(4);
	expect(logStates(hub)[0]!.problem).toBeNull();
});

const tokens = (input: number, cached: number, output: number) => ({
	input_tokens: input,
	cached_input_tokens: cached,
	output_tokens: output,
	reasoning_output_tokens: 1,
	total_tokens: input + output,
});
const codexLine = (type: string, payload: object) =>
	`${JSON.stringify({ timestamp: "2026-07-14T10:00:00.000Z", type, payload })}\n`;
const counted = (total: object, last: object) =>
	codexLine("event_msg", {
		type: "token_count",
		info: { total_token_usage: total, last_token_usage: last },
		rate_limits: null,
	});

test("Codex: totals become requests, repeats and forks don't count twice", async () => {
	const { hub, path, rows } = await setup();
	const context = codexLine("turn_context", { cwd: "/work/shop", model: "gpt-6.1-sol" });
	const one = counted(tokens(1000, 0, 50), tokens(1000, 0, 50));
	const two = counted(tokens(3000, 900, 80), tokens(2000, 900, 30));
	writeFileSync(
		path("codex/sessions/2026/07/14/rollout-1.jsonl"),
		codexLine("session_meta", { id: "th1", cwd: "/work/shop" }) +
			codexLine("event_msg", { type: "token_count", info: null }) +
			context +
			one +
			one +
			two,
	);
	const three = counted(tokens(3500, 900, 90), tokens(500, 0, 10));
	writeFileSync(
		path("codex/sessions/2026/07/14/rollout-2.jsonl"),
		codexLine("session_meta", { id: "th2", forked_from_id: "th1", cwd: "/work/shop" }) +
			codexLine("session_meta", { id: "th1" }) +
			context +
			one +
			two +
			three,
	);
	chooseLogs(hub, { codex: true });
	await readLogs(hub);
	expect(rows()).toMatchObject([
		{
			source: "codex",
			model: "openai/gpt-6.1-sol",
			project: "/work/shop",
			input: 1000,
			cache_read: 0,
			output: 50,
			paid: 0,
		},
		{ input: 1100, cache_read: 900, output: 30 },
		{ input: 500, cache_read: 0, output: 10 },
	]);
	// The next line is counted from the totals before it, also after a restart.
	appendFileSync(
		path("codex/sessions/2026/07/14/rollout-2.jsonl"),
		counted(tokens(4000, 1000, 100), tokens(500, 100, 10)),
	);
	await readLogs(hub);
	expect(rows().at(-1)).toMatchObject({ input: 400, cache_read: 100, output: 10 });
});

test("a lot of log is read in pieces, and the hub answers in between", async () => {
	const { hub, path, call, totals } = await setup();
	const filler = `${JSON.stringify({ type: "user", message: { content: "x".repeat(3_000_000) } })}\n`;
	const file = path(FILE);
	writeFileSync(file, "");
	for (let part = 0; part < 20; part++)
		appendFileSync(file, filler + Array.from({ length: 100 }, (_, i) => claude(`m${part}-${i}`, 1)).join(""));
	chooseLogs(hub, { "claude-code": true });
	let done = false;
	const reading = readLogs(hub).then(() => {
		done = true;
	});
	let answers = 0;
	while (!done && answers < 5) {
		expect((await call("/api/logs")).status).toBe(200);
		answers++;
	}
	expect(done).toBe(false);
	await reading;
	expect(totals()).toEqual({ requests: 2000, output: 2000 });
}, 60_000);

test("Claude Code through the hub counts once, whichever is written first", async () => {
	const { hub, path, rows, totals } = await setup();
	addModel(hub, "cloud/good");
	const ask = (answer: string) =>
		collect(dispatch(hub, { model: "auto", messages: [user("hi")], who: { type: "app", id: "a" }, answer }));
	const file = path(FILE);
	chooseLogs(hub, { "claude-code": true });
	await ask("msg_1");
	writeFileSync(file, claude("msg_1", 5) + claude("msg_10", 5));
	await readLogs(hub);
	expect(rows()).toHaveLength(1); // msg_10 went straight to its provider
	appendFileSync(file, claude("msg_2", 1));
	await readLogs(hub);
	expect(rows()).toHaveLength(2);
	await ask("msg_2");
	appendFileSync(file, claude("msg_2", 9));
	await readLogs(hub);
	expect(rows()).toHaveLength(1);
	expect(totals()).toEqual({ requests: 1, output: 5 });
	expect(hub.db.get("SELECT total(requests) AS n FROM usage_hours")).toEqual({ n: 3 });
});

test("a Codex session that Codex sent to the hub isn't counted again from its log", async () => {
	const { hub, path, rows } = await setup();
	const session = (id: string, model_provider: string) =>
		codexLine("session_meta", { id, cwd: "/work/shop", model_provider }) +
		codexLine("turn_context", { cwd: "/work/shop", model: "gpt-6.1-sol" }) +
		counted(tokens(1000, 0, 50), tokens(1000, 0, 50));
	writeFileSync(path("codex/sessions/2026/07/14/rollout-1.jsonl"), session("a", "roundhouse"));
	writeFileSync(path("codex/sessions/2026/07/14/rollout-2.jsonl"), session("b", "openai"));
	chooseLogs(hub, { codex: true });
	await readLogs(hub);
	expect(rows()).toHaveLength(1);
});

test("a long request in a log has the long price, and a model nobody knows has none", async () => {
	const { hub, path, rows } = await setup();
	const one = (thread: string, model: string, input: number) =>
		codexLine("session_meta", { id: thread, cwd: "/work/shop" }) +
		codexLine("turn_context", { cwd: "/work/shop", model }) +
		counted(tokens(input, 0, 0), tokens(input, 0, 0));
	const file = (n: number) => path(`codex/sessions/2026/07/14/rollout-${n}.jsonl`);
	writeFileSync(file(1), one("a", "gpt-6.1-sol", 272_000));
	writeFileSync(file(2), one("b", "gpt-6.1-sol", 272_001));
	writeFileSync(file(3), one("c", "gpt-99-comet", 1000));
	chooseLogs(hub, { codex: true });
	await readLogs(hub);
	const costs = rows().map((row) => Number(row.cost));
	expect(costs[0]).toBeCloseTo(0.544, 6);
	expect(costs[1]).toBeCloseTo(1.088004, 6);
	expect(hub.db.all("SELECT unpriced FROM ledger ORDER BY id")).toEqual([
		{ unpriced: 0 },
		{ unpriced: 0 },
		{ unpriced: 1 },
	]);
});
