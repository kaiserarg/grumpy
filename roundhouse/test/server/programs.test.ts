// Claude Code and Codex are played by small programs that print what the docs and Codex's source say they print.
// The real ones are never started, and nothing here was recorded from a session.
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { claudeArgs, claudeCode } from "../../src/server/agents/claude-code.ts";
import { codex, codexArgs, resetIn } from "../../src/server/agents/codex.ts";
import { assignment, atLeast, environment, patience } from "../../src/server/agents/program.ts";
import type { Assignment, Ended, Worker } from "../../src/server/board/worker.ts";
import { addQuota, changeQuota } from "../../src/server/quota/quotas.ts";
import type { Project, Step, Task } from "../../src/shared/board.ts";
import { NewQuota } from "../../src/shared/quota.ts";
import { testHub } from "./helpers.ts";

const folder = () => {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-program-")));
	onTestFinished(() => rmSync(path, { recursive: true, force: true }));
	return path;
};

/** Puts a program on the PATH, before a real one. `code` can use: args, print(event), read() for a line of input, sleep(ms). */
function program(name: string, version: string, code: string) {
	const bin = folder();
	const path = join(bin, name);
	writeFileSync(
		path,
		`#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("${version} (stand-in)"); process.exit(0); }
fs.appendFileSync(join(${JSON.stringify(bin)}, "calls"), JSON.stringify({ args, env: process.env, cwd: process.cwd() }) + "\\n");
const calls = fs.readFileSync(join(${JSON.stringify(bin)}, "calls"), "utf8").trim().split("\\n").length;
const print = (event) => fs.writeSync(1, JSON.stringify(event) + "\\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = []; const waiting = []; let ended = false;
const input = require("node:readline").createInterface({ input: process.stdin });
input.on("line", (line) => waiting.length ? waiting.shift()(line) : lines.push(line));
input.on("close", () => { ended = true; for (const go of waiting.splice(0)) go(null); });
const read = () => lines.length ? Promise.resolve(lines.shift()) : ended ? Promise.resolve(null) : new Promise((go) => waiting.push(go));
const rest = async () => { const all = []; for (let line; (line = await read()) !== null; ) all.push(line); return all.join("\\n"); };
(async () => { ${code} })();`,
	);
	chmodSync(path, 0o755);
	vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	return {
		calls: () =>
			readFileSync(join(bin, "calls"), "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string>; cwd: string }),
	};
}

function assigned(
	more: { run?: Partial<Assignment>; project?: Partial<Project>; task?: Partial<Task> } = {},
) {
	const { hub } = testHub();
	const worktree = folder();
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
			cwd: worktree,
			encoding: "utf8",
		});
	git("init", "-q");
	writeFileSync(join(worktree, "a.txt"), "one\n");
	git("add", "-A");
	git("commit", "-qm", "Start");
	const steps: Step[] = [];
	const stop = new AbortController();
	const run: Assignment = {
		id: "run1",
		agent: "Agent 1",
		project: {
			id: "p1",
			name: "Shop",
			path: worktree,
			checks: "pnpm check",
			brief: "Be kind.",
			network: false,
			...more.project,
		} as Project,
		task: { id: 7, number: 3, title: "Add a till", doneWhen: "It rings.", ...more.task } as Task,
		worktree,
		branch: "task-3",
		base: git("rev-parse", "HEAD").trim(),
		model: "auto",
		attempt: 0,
		returned: 0,
		session: null,
		feedback: null,
		signal: stop.signal,
		emit: (step) => steps.push(step),
		beat: () => {},
		...more.run,
	};
	const of = <T extends Step["type"]>(type: T) =>
		steps.filter((step) => step.type === type) as Extract<Step, { type: T }>[];
	const work = (worker: Worker) => worker.start(hub, run);
	return { hub, run, steps, of, stop, work };
}

const usage =
	"{ input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000 }";
const init =
	'print({ type: "system", subtype: "init", session_id: "s1", model: "claude-opus-5-6", mcp_servers: [{ name: "crosstie", status: "connected" }] });';
const result = (text: string, more = "") =>
	`print({ type: "result", subtype: "success", is_error: false, session_id: "s1", result: ${JSON.stringify(text)}, total_cost_usd: 0.5,
		modelUsage: { "claude-opus-5-6": { inputTokens: 20, outputTokens: 300, cacheReadInputTokens: 9000, cacheCreationInputTokens: 200, costUSD: 0.5 } } ${more} });`;

test("Claude Code: what it prints becomes steps, and its answer the summary", async () => {
	const { calls } = program(
		"claude",
		"2.1.358",
		`const first = JSON.parse(await read());
		${init}
		print({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Look" } } });
		const said = (id, content, parent = null) => print({ type: "assistant", session_id: "s1", parent_tool_use_id: parent, message: { id, model: "claude-opus-5-6", content, usage: ${usage} } });
		said("m1", [{ type: "thinking", thinking: "Hm." }]);
		said("m1", [{ type: "text", text: "Looking." }]);
		said("m1", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls\\n-la" } }]);
		console.log("a warning that isn't JSON");
		print({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a.txt" }] }] } });
		said("m2", [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: process.cwd() + "/a.txt", old_string: "one", new_string: "two" } }]);
		print({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] }, tool_use_result: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-one", "+two"] }] } });
		said("m3", [{ type: "text", text: "from a helper" }], "t9");
		print({ type: "system", subtype: "permission_denied", tool_name: "Bash", message: "curl needs approval" });
		print({ type: "something_new", field: 1 });
		${result("Added it. ")}
		if (await read() !== null) print({ type: "result", subtype: "success", is_error: true, result: "stdin should have ended" });
		fs.writeFileSync("prompt", first.message.content);`,
	);
	const { run, of, work } = assigned();
	expect(await work(claudeCode).done).toEqual({ result: "done", summary: "Added it." });
	expect(of("model")).toEqual([{ type: "model", model: "anthropic/claude-opus-5-6" }]);
	expect(of("session")).toEqual([{ type: "session", id: "s1" }]);
	expect(of("said").map((step) => step.text)).toEqual(["Looking."]);
	expect(of("thinking")).toHaveLength(1);
	expect(of("delta")).toEqual([{ type: "delta", of: "said", text: "Look" }]);
	expect(of("tool")).toMatchObject([
		{ id: "t1", kind: "command", title: "ls -la" },
		{ id: "t2", kind: "edit", title: "Edit a.txt" },
	]);
	expect(of("tool_done")[0]).toEqual({ type: "tool_done", id: "t1", ok: true, output: "a.txt" });
	expect(of("edit")).toEqual([
		{ type: "edit", id: "t2", path: "a.txt", diff: "@@ -1,1 +1,1 @@\n-one\n+two" },
	]);
	expect(of("note").map((step) => step.text)).toContain("Not allowed: Bash. curl needs approval");
	// 20 in, 300 out and 200 written to the cache, however often a message was repeated.
	expect(of("usage").reduce((sum, step) => sum + step.tokens, 0)).toBe(520);
	expect(of("usage").reduce((sum, step) => sum + step.cost, 0)).toBe(0.5);
	const prompt = readFileSync(join(run.worktree, "prompt"), "utf8");
	for (const part of ["Task 3: Add a till", "It rings.", "Be kind.", "pnpm check", "STUCK:"])
		expect(prompt).toContain(part);
	expect(calls()[0]!.cwd).toBe(run.worktree);
});

test("Claude Code: edits and the project's own checks are allowed, and nothing is bypassed", () => {
	const { run } = assigned({
		project: { checks: "pnpm check\nrm *\n# no" },
		run: { model: "anthropic/claude-sonnet-5-6", session: "s0" },
	});
	const args = claudeArgs(run, "2.1.358");
	const after = (flag: string) => args[args.indexOf(flag) + 1];
	expect(after("--permission-mode")).toBe("acceptEdits");
	expect(args.join(" ")).not.toMatch(/dangerously|bypass/);
	const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
	expect(allowed).toEqual(["mcp__crosstie", "Bash(pnpm check)"]);
	expect(after("--disallowedTools")).toBe("Bash(git push *)");
	expect(after("--model")).toBe("claude-sonnet-5-6");
	expect(after("--resume")).toBe("s0");
	const memory = JSON.parse(after("--mcp-config")!).mcpServers.crosstie;
	expect(existsSync(memory.args[0])).toBe(true);
	expect(memory.env).toMatchObject({ CROSSTIE_RUN: "run1", CROSSTIE_TASK: "p1#3" });
	// The flag came with 2.1.259, and older ones refuse to start with it.
	expect(claudeArgs(run, "2.1.200")).not.toContain("--permission-prompts");
	expect(claudeArgs({ ...run, model: "openai/gpt" }, "2.1.358")).not.toContain("--model");
});

test("what a repository wrote for these programs doesn't run, and its guide is still heard", async () => {
	const { run, hub } = assigned();
	const args = claudeArgs(run, "2.1.358");
	expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
	expect(codexArgs(run, null)).toContain(`projects={ "${run.worktree}" = { trust_level = "untrusted" } }`);

	const secret = join(folder(), "key");
	writeFileSync(secret, "sk-outside ".repeat(50));
	symlinkSync(secret, join(run.worktree, "AGENTS.md"));
	writeFileSync(join(run.worktree, "CLAUDE.md"), "Tabs, not spaces. ".repeat(20));
	const prompt = await assignment(hub, run);
	expect(prompt).toContain("Tabs, not spaces.");
	expect(prompt).not.toContain("sk-outside");
});

test("no key of the hub reaches them, and their own sign-in does", () => {
	vi.stubEnv("ANTHROPIC_API_KEY", "sk-1");
	vi.stubEnv("OPENAI_API_KEY", "sk-2");
	vi.stubEnv("HF_TOKEN", "hf");
	vi.stubEnv("ROUNDHOUSE_HOME", "/x");
	vi.stubEnv("CLAUDECODE", "1");
	vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "theirs");
	vi.stubEnv("CLAUDE_CONFIG_DIR", "/cfg");
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const env = environment();
	for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "HF_TOKEN", "ROUNDHOUSE_HOME", "CLAUDECODE"])
		expect(env).not.toHaveProperty(name);
	expect(env).toMatchObject({
		CLAUDE_CODE_OAUTH_TOKEN: "theirs",
		CLAUDE_CONFIG_DIR: "/cfg",
		PATH: process.env.PATH,
	});
});

test("Claude Code: messages reach it while it works, and before it has started", async () => {
	program(
		"claude",
		"2.1.358",
		`await read(); ${init}
		const early = JSON.parse(await read()).message.content;
		print({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "ready" }] } });
		const late = JSON.parse(await read()).message.content;
		${result("X").replace('"X"', "early + ' | ' + late")}`,
	);
	const { work, of } = assigned();
	const working = work(claudeCode);
	working.message("person", "Use blue.");
	await vi.waitFor(() => expect(of("said")).toHaveLength(1), 10_000);
	working.message("Agent 2", "I changed the colours.");
	const ended = await working.done;
	expect(ended).toMatchObject({ result: "done" });
	expect((ended as { summary: string }).summary).toMatch(/^Use blue\. \| Message from Agent 2/);
	expect(of("message")).toHaveLength(2);
});

test.each<[string, string, Partial<Ended>]>([
	["asks for a person", result("STUCK: Which bank?"), { result: "stuck", why: "Which bank?" }],
	[
		"isn't signed in",
		result("Not logged in · Please run /login").replace("is_error: false", "is_error: true"),
		{
			result: "stuck",
			why: "Claude Code isn't signed in. Run `claude` in a terminal, sign in, and try again.",
		},
	],
	[
		"used up the plan",
		`print({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1798200000 } }); ${result("You've hit your session limit").replace("is_error: false", "is_error: true")}`,
		{ result: "failed", retryAt: "2026-12-25T12:00:00.000Z" },
	],
	[
		"breaks",
		`console.error("first\\nout of memory"); process.exit(3);`,
		{ result: "failed", why: "out of memory" },
	],
	[
		"ends with an error",
		`print({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["it broke"] });`,
		{ result: "failed", why: "it broke" },
	],
])("Claude Code %s", async (_, code, expected) => {
	program("claude", "2.1.358", `await read(); ${code}`);
	expect(await assigned().work(claudeCode).done).toMatchObject(expected);
});

test("Claude Code: goes on with its session, counts only what is new, and starts over when the session is gone", async () => {
	const { calls } = program(
		"claude",
		"2.1.358",
		`const prompt = JSON.parse(await read()).message.content; fs.writeFileSync("prompt" + calls, prompt);
		if (args.includes("gone")) { console.error("No conversation found with session ID: gone"); process.exit(1); }
		${init} ${result("Done")}`,
	);
	const { hub, run, work, of } = assigned({ run: { session: "s1", feedback: "2 tests failed" } });
	hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'Shop', '/shop', '')");
	hub.db.run(
		"INSERT INTO tasks (id, project, number, title, created_at, updated_at) VALUES (7, 'p1', 3, 'T', '', '')",
	);
	hub.db.run(
		"INSERT INTO runs (id, task, agent, worker, started_at, beat_at, ended_at, session, tokens, cost) VALUES ('run0', 7, 'A', 'claude-code', '', '', '', 's1', 400, 0.3)",
	);
	await work(claudeCode).done;
	expect(calls()[0]!.args).toEqual(expect.arrayContaining(["--resume", "s1"]));
	const prompt = readFileSync(join(run.worktree, "prompt1"), "utf8");
	expect(prompt).toContain("2 tests failed");
	expect(prompt).not.toContain("Be kind.");
	expect(of("usage").reduce((sum, step) => sum + step.tokens, 0)).toBe(120);
	expect(of("usage").reduce((sum, step) => sum + step.cost, 0)).toBeCloseTo(0.2);

	const other = assigned({ run: { session: "gone", feedback: "2 tests failed" } });
	expect(await other.work(claudeCode).done).toMatchObject({ result: "done" });
	expect(
		other
			.of("note")
			.map((step) => step.text)
			.join(),
	).toContain("starts over");
	expect(calls().at(-1)!.args).not.toContain("--resume");
});

test("stopping ends the program and what it started, also when it doesn't listen", async () => {
	program(
		"claude",
		"2.1.358",
		`process.on("SIGTERM", () => {});
		const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
		fs.writeFileSync("pids", process.pid + " " + child.pid); ${init} setInterval(() => {}, 1000);`,
	);
	const before = patience.stop;
	patience.stop = 300;
	onTestFinished(() => {
		patience.stop = before;
	});
	const { run, work, of } = assigned();
	const working = work(claudeCode);
	await vi.waitFor(() => expect(of("session")).toHaveLength(1), 10_000);
	const pids = readFileSync(join(run.worktree, "pids"), "utf8").split(" ").map(Number);
	await working.stop();
	expect(await working.done).toEqual({ result: "stopped" });
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			// Ended, and not yet cleared away by init.
			return !(existsSync(`/proc/${pid}/stat`) && / Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")));
		} catch {
			return false;
		}
	};
	await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), 5000);
});

test("Codex: items become steps, with real diffs, and a message is heard in the same session", async () => {
	const { calls } = program(
		"codex",
		"0.150.0",
		`const prompt = await rest(); fs.writeFileSync("../" + require("node:path").basename(process.cwd()) + "-p" + calls, prompt);
		print({ type: "thread.started", thread_id: "th1" });
		print({ type: "turn.started" });
		if (calls === 1) {
			print({ type: "item.started", item: { id: "i1", type: "command_execution", command: "ls", aggregated_output: "", exit_code: null, status: "in_progress" } });
			print({ type: "item.completed", item: { id: "i1", type: "command_execution", command: "ls", aggregated_output: "no", exit_code: 2, status: "failed" } });
			fs.writeFileSync("a.txt", "two\\n"); fs.writeFileSync("new.txt", "hi\\n");
			print({ type: "item.completed", item: { id: "i2", type: "file_change", status: "completed", changes: [{ path: process.cwd() + "/a.txt", kind: "update" }, { path: "new.txt", kind: "add" }] } });
			print({ type: "item.completed", item: { id: "i3", type: "mcp_tool_call", server: "crosstie", tool: "recall", arguments: { query: "x" }, status: "completed", result: { content: [{ type: "text", text: "known" }] } } });
			print({ type: "error", message: "Reconnecting... 1/5" });
			await sleep(500);
		}
		print({ type: "item.completed", item: { id: "i4", type: "agent_message", text: "Answer " + calls } });
		print({ type: "turn.completed", usage: { input_tokens: 1000 * calls, cached_input_tokens: 900 * calls, output_tokens: 50 * calls, reasoning_output_tokens: 20 } });`,
	);
	const { run, work, of } = assigned();
	const working = work(codex);
	await vi.waitFor(() => expect(of("tool_done")).toHaveLength(3), 10_000);
	working.message("person", "Also the door.");
	expect(await working.done).toEqual({ result: "done", summary: "Answer 2" });
	expect(of("tool").map(({ kind, title }) => `${kind} ${title}`)).toEqual([
		"command ls",
		"edit Edit a.txt, new.txt",
		"memory crosstie recall",
	]);
	expect(of("tool_done")[0]).toMatchObject({ ok: false, code: 2, output: "no" });
	expect(of("edit").map(({ path, diff }) => [path, diff])).toEqual([
		["a.txt", "@@ -1 +1 @@\n-one\n+two\n"],
		["new.txt", "@@ -0,0 +1 @@\n+hi\n"],
	]);
	expect(of("usage")).toEqual([
		// It chose the model by itself, so nobody knows the price. Its counts go on from the first answer.
		{ type: "usage", tokens: 150, cost: 0, unpriced: true },
		{ type: "usage", tokens: 150, cost: 0, unpriced: true },
	]);
	expect(calls()[1]!.args.slice(-3)).toEqual(["resume", "th1", "-"]);
	expect(readFileSync(`${run.worktree}-p2`, "utf8").trim()).toBe("Also the door.");
	for (const n of [1, 2]) rmSync(`${run.worktree}-p${n}`);
});

test("Codex: what it chose by itself gets its price from its log, when that may be read", async () => {
	const home = folder();
	vi.stubEnv("CODEX_HOME", home);
	mkdirSync(join(home, "sessions"));
	program(
		"codex",
		"0.150.0",
		`await rest();
		const line = (type, payload) => JSON.stringify({ timestamp: new Date(Date.now() + 1000).toISOString(), type, payload }) + "\\n";
		const used = { input_tokens: 1000000, cached_input_tokens: 0, output_tokens: 0 };
		fs.writeFileSync(join(process.env.CODEX_HOME, "sessions", "rollout-1.jsonl"),
			line("session_meta", { id: "th9", cwd: process.cwd() }) + line("turn_context", { model: "gpt-6.1-sol" })
			+ line("event_msg", { type: "token_count", info: { total_token_usage: used, last_token_usage: used } }));
		print({ type: "thread.started", thread_id: "th9" });
		print({ type: "item.completed", item: { id: "i1", type: "agent_message", text: "Done" } });
		print({ type: "turn.completed", usage: used });`,
	);
	const { hub, work, of } = assigned();
	hub.db.set("logs", { codex: true });
	expect(await work(codex).done).toEqual({ result: "done", summary: "Done" });
	// A million tokens in one prompt, at the price for long ones.
	expect(of("usage")).toEqual([{ type: "usage", tokens: 1_000_000, cost: 4, unpriced: false }]);
	expect(of("model")).toEqual([{ type: "model", model: "openai/gpt-6.1-sol" }]);
});

test("Codex: stays in its sandbox, and has the network only when the project does", () => {
	const { run } = assigned({ run: { model: "openai/gpt-6.1-sol" } });
	const args = codexArgs(run, null);
	expect(args.slice(0, 6)).toEqual(["exec", "--json", "--sandbox", "workspace-write", "--cd", run.worktree]);
	expect(args).toContain("sandbox_workspace_write.network_access=false");
	expect(args.join(" ")).not.toMatch(/danger|bypass|yolo/);
	expect(args[args.indexOf("--model") + 1]).toBe("gpt-6.1-sol");
	expect(codexArgs({ ...run, project: { ...run.project, network: true } }, null)).toContain(
		"sandbox_workspace_write.network_access=true",
	);
});

test.each<[string, string, Partial<Ended>]>([
	[
		"isn't signed in",
		`print({ type: "turn.failed", error: { message: "401 Unauthorized: run codex login" } }); process.exit(1)`,
		{ result: "stuck" },
	],
	[
		"used up the plan",
		`print({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 2 hours 5 minutes." } }); process.exit(1)`,
		{ result: "failed", retryAt: "2026-07-14T12:05:00.000Z" },
	],
	["breaks", `console.error("bad config"); process.exit(1)`, { result: "failed", why: "bad config" }],
])("Codex %s", async (_, code, expected) => {
	program("codex", "0.150.0", `await rest(); ${code}`);
	const { hub, run } = assigned();
	hub.now = () => new Date("2026-07-14T10:00:00Z");
	expect(await codex.start(hub, run).done).toMatchObject(expected);
});

test("a used-up limit on the plan keeps them from starting; a soft one doesn't", async () => {
	const { hub, run } = assigned();
	program("claude", "2.1.358", "");
	program("codex", "99.0.0", "");
	hub.db.set("time_zone", "UTC");
	const { id } = addQuota(
		hub,
		NewQuota.parse({
			label: "Claude, week",
			scope: { type: "source", id: "claude-code" },
			unit: "tokens",
			amount: 100,
			span: "week",
		}),
	);
	const add = (input: number, ref: string) =>
		hub.db.run(
			"INSERT INTO ledger (at, source, source_ref, model, provider, who_type, who_id, input, paid, status) VALUES (?, 'claude-code', ?, 'm', 'anthropic', 'system', 'x', ?, 0, 'ok')",
			hub.now().toISOString(),
			ref,
			input,
		);
	add(99, "1");
	expect(await claudeCode.missing(hub, run.project)).toBeNull();
	add(1, "2");
	expect(await claudeCode.missing(hub, run.project)).toMatch(
		/^“Claude, week” \(100 tokens a week\) is used up\. It resets .+\.$/,
	);
	expect(await codex.missing(hub, run.project)).toBeNull();
	changeQuota(hub, id, { hard: false });
	expect(await claudeCode.missing(hub, run.project)).toBeNull();
});

test("what is missing is said", async () => {
	const { hub, run } = assigned();
	vi.stubEnv("PATH", folder());
	expect(await claudeCode.missing(hub, run.project)).toMatch("isn't installed");
	expect(await codex.missing(hub, run.project)).toMatch("isn't installed");
	program("claude", "1.0.90", "");
	expect(await claudeCode.missing(hub, run.project)).toMatch("1.0.90 is too old");
	program("claude", "2.1.358", "");
	expect(await claudeCode.missing(hub, run.project)).toBeNull();
	expect([atLeast("2.1.9", "2.1.10"), atLeast("2.2.0", "2.1.10"), atLeast("2.1.10", "2.1.10")]).toEqual([
		false,
		true,
		true,
	]);
	expect(resetIn("no idea", new Date())).toBeUndefined();
});
