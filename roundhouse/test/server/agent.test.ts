import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open } from "crosstie";
import { describe, expect, onTestFinished, test } from "vitest";
import { definitions, doubled, lost } from "../../src/server/agents/definitions.ts";
import { confine, diff, edit, list, plainText, read, search, write } from "../../src/server/agents/files.ts";
import { hubWorker } from "../../src/server/agents/loop.ts";
import { understand } from "../../src/server/agents/tools.ts";
import type { Assignment, Ended } from "../../src/server/board/worker.ts";
import type { AdapterEvent, Call } from "../../src/server/providers/adapter.ts";
import type { Project, Step, Task } from "../../src/shared/board.ts";
import type { Message, Stop } from "../../src/shared/llm.ts";
import { addModel, testHub } from "./helpers.ts";

const usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
/** One answer of the model: words, tools to call, or both. */
function answer(text: string, calls: [string, unknown][] = [], more: { stop?: Stop; input?: number } = {}) {
	const parts = calls.map(([name, args], i) => ({ type: "tool_call" as const, id: `c${i}`, name, args }));
	const message: Message = {
		role: "assistant",
		content: [...(text ? [{ type: "text" as const, text }] : []), ...parts],
	};
	const stop = more.stop ?? (calls.length ? "tool" : "end");
	return [
		...(text ? [{ type: "text" as const, text }] : []),
		...parts,
		{ type: "done", stop, message, usage: { ...usage, input: more.input ?? 100 } },
	] as AdapterEvent[];
}
type Turn = AdapterEvent[] | ((call: Call, name: string) => AdapterEvent[]);

/** A project with a task, claimed, in a worktree of its own. `turns` is what the model does, one after another. */
function desk(
	turns: Turn[],
	more: { project?: Partial<Project>; run?: Partial<Assignment>; model?: boolean } = {},
) {
	const left = [...turns];
	const { hub, calls } = testHub({
		script: (call, name) => {
			const next = left.shift();
			if (!next) throw new Error("The test has no more turns.");
			return typeof next === "function" ? next(call, name) : next;
		},
	});
	if (more.model !== false) addModel(hub, "cloud/good", { tier: 2 });
	const path = join(hub.home, "repo");
	const worktree = join(hub.home, "worktrees", "p", "1");
	mkdirSync(path);
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", path, ...args], { stdio: "pipe" })
			.toString()
			.trim();
	git("init", "-q", "-b", "main");
	writeFileSync(join(path, "a.txt"), "one\ntwo\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
	git("worktree", "add", "-qb", "task/1", worktree);
	hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Demo', ?, '')", path);
	const task = hub.db.run(
		"INSERT INTO tasks (project, number, title, created_at, updated_at) VALUES ('p', 1, 'Say three', '', '')",
	).id;
	const project = {
		...{
			id: "p",
			name: "Demo",
			path,
			target: "main",
			checks: "",
			setup: "",
			brief: "",
			agents: 1,
			worker: "hub",
		},
		...{ model: "auto", review: true, network: false, checkMinutes: 5, ...more.project },
	} as Project;
	const steps: Step[] = [];
	const stop = new AbortController();
	const start = (run: Partial<Assignment> = {}) => {
		const id = run.id ?? "r1";
		hub.db.run("UPDATE runs SET ended_at = '' WHERE id <> ?", id);
		hub.db.run(
			"INSERT INTO runs (id, task, agent, worker, started_at, beat_at) VALUES (?, ?, 'Agent 1', 'hub', ?, '')",
			id,
			task,
			new Date().toISOString(),
		);
		return hubWorker.start(hub, {
			...{ id, agent: "Agent 1", project, worktree, branch: "task/1", base: git("rev-parse", "main") },
			task: {
				id: task,
				project: "p",
				number: 1,
				title: "Say three",
				doneWhen: "a.txt has three lines.",
			} as Task,
			...{ model: "auto", attempt: 0, returned: 0, session: null, feedback: null, signal: stop.signal },
			emit: (step) => {
				steps.push(step);
				if (step.type === "model") hub.db.run("UPDATE runs SET model = ? WHERE id = ?", step.model, id);
			},
			beat: () => {},
			...more.run,
			...run,
		});
	};
	const session = () => steps.findLast((step) => step.type === "session")?.id ?? null;
	const notes = async () => {
		const memory = await open(worktree);
		const all = await memory.standing();
		memory.close();
		return all;
	};
	return { notes, hub, calls, worktree, path, steps, start, stop, session, git, left };
}
/** What the model was sent last, as text. */
const seen = (call: { messages: Message[] } | undefined) => JSON.stringify(call?.messages);
const third = ["edit_file", { path: "a.txt", old: "two\n", new: "two\nthree\n" }] as [string, unknown];
const finish = ["finish", { summary: "Added a line." }] as [string, unknown];

describe("definitions", () => {
	test("in the languages people use, and not what only looks like one", () => {
		const names = (body: string) => definitions(body).map((one) => one.name);
		expect(
			names(`export default async function load(a) {
export const add = (a: number, b = 2): number => a + b;
const twice = async function () {
class Stack<T> extends Base {
	static async #pushAll(items: T[]): Promise<void> {
	get size() {
	constructor(private x) {
export type Name = string;
test("adds two", () => {
	if (x) {
	for (const a of b) {
	return call(x);
// function no() {
const plain = 3;
	} else if (y) {`),
		).toEqual("load add twice Stack #pushAll size constructor Name".split(" ").concat('"adds two"'));
		expect(names("def a(self):\n    async def b():\nclass C(D):\n    x = a(1)\n# def no():")).toEqual([
			"a",
			"b",
			"C",
		]);
		expect(names("func (s *Stack) Push(x int) {\nfunc New() *Stack {\ntype Stack struct {")).toEqual([
			...["Push", "New", "Stack"],
		]);
		expect(names("pub(crate) fn run(&self) -> u8 {\nimpl Foo for Bar {\nstruct Bar {")).toEqual([
			"run",
			"Bar",
		]);
		expect(names("public static void main(String[] args) {\nint add(int a, int b) {\n  add(1, 2);")).toEqual([
			...["main", "add"],
		]);
	});

	test("lost, but not when it was renamed or moved", () => {
		const two = "function a() {\n\treturn 1;\n}\nfunction b(x) {\n\treturn x;\n}\n";
		expect(lost(two, two.replace("a()", "first()"))).toEqual([]);
		expect(
			lost(two, two.replace("function b(x) {\n\treturn x;", "function sum(x, y) {\n\treturn x + y;")),
		).toEqual(["b"]);
		expect(lost(two, two.replace("b(x)", "b(x, y)"))).toEqual([]);
		expect(doubled(two, `${two}function a() {\n}\n`)).toEqual([{ name: "a", line: 1 }]);
		// Overloads, and methods of the same name in two classes.
		expect(
			doubled(
				"function a(x: string): void;\n",
				"function a(x: string): void;\nfunction a(x: number): void;\nfunction a(x: any) {\n",
			),
		).toEqual([]);
		expect(doubled("class A {\n\trun() {\n", "class A {\n\trun() {\nclass B {\n\trun() {\n")).toEqual([]);
	});

	test("a long line of anything takes no time", () => {
		const began = performance.now();
		for (const part of ["a ", "a<", "const x = (", "public ", "a.b "])
			definitions(`${part.repeat(190)}\n`.repeat(200));
		expect(performance.now() - began).toBeLessThan(1500);
	});
});

describe("the loop", () => {
	test("a small model can't drop functions by sending the same again, only by taking them out", async () => {
		const body = "function a() {\n\treturn 1;\n}\nfunction b() {\n\treturn 2;\n}\n";
		const write = (content: string) => answer("", [["write_file", { path: "f.js", content }]]);
		const { start, worktree, hub, calls } = desk([
			write(body),
			write("function c() {\n}\n"),
			write("function c() {\n}\n"),
			write(body.replaceAll("\n", " ")),
			answer("", [["edit_file", { path: "f.js", old: "function b() { return 2; }", new: "" }]]),
			answer("", [finish]),
		]);
		addModel(hub, "cloud/good", { tier: 1 });
		await start().done;
		expect(seen(calls[3])).toContain("empty `new`");
		expect(seen(calls[4])).toContain("all on one line");
		expect(readFileSync(join(worktree, "f.js"), "utf8")).toBe("function a() {\n\treturn 1;\n}\n");
	});

	test("a small model sees files without line numbers, which it would copy", async () => {
		const { start, calls, hub } = desk([
			answer("", [["read_file", { path: "a.txt" }]]),
			answer("", [third]),
			answer("", [finish]),
		]);
		addModel(hub, "cloud/good", { tier: 1 });
		await start().done;
		expect(seen(calls[0])).toContain("```\\none\\ntwo\\n```");
		expect(calls[1]!.messages.at(-1)).toMatchObject({ content: [{ content: "one\ntwo" }] });
	});

	test("an edit that drops a function is refused once, and made when it is meant", async () => {
		const body = "function a() {\n\treturn 1;\n}\n\nfunction b() {\n\treturn 2;\n}\n";
		const drop = [
			"edit_file",
			{ path: "f.js", old: "function b() {\n\treturn 2;", new: "function c() {\n\treturn 3;" },
		];
		const whole = ["write_file", { path: "f.js", content: "function c() {\n\treturn 3;\n}\n" }];
		const remove = ["edit_file", { path: "f.js", old: "\nfunction b() {\n\treturn 2;\n}\n", new: "" }];
		const { start, worktree, calls } = desk([
			answer("", [["write_file", { path: "f.js", content: body }]]),
			answer("", [drop as [string, unknown]]),
			answer("", [whole as [string, unknown]]),
			answer("", [remove as [string, unknown]]),
			answer("", [
				["edit_file", { path: "f.js", old: "\treturn 1;\n}\n", new: "\treturn 1;\n}\nfunction a() {\n}\n" }],
			]),
			answer("", [["edit_file", { path: "f.js", old: "function a() {\n", new: "" }]]),
			answer("", [["edit_file", { path: "f.js", old: "\treturn 1;\n}", new: "\treturn 4;\n" }]]),
			answer("", [whole as [string, unknown]]),
			answer("", [whole as [string, unknown]]),
			answer("", [finish]),
		]);
		expect((await start().done).result).toBe("done");
		expect(seen(calls[2])).toContain("would remove b from f.js");
		expect(seen(calls[3])).toContain("f.js has a, b now, and your text doesn't");
		expect(seen(calls[5])).toContain("f.js has a at line 1 already");
		expect(seen(calls[6])).toContain("would remove a from f.js");
		expect(seen(calls[7])).toContain("f.js would have 1 more `{` than `}`");
		expect(readFileSync(join(worktree, "f.js"), "utf8")).toBe("function c() {\n\treturn 3;\n}\n");
	});

	test("reads, edits, finishes, and shows each step", async () => {
		const { start, worktree, steps, calls } = desk([
			answer("I'll look.", [
				["read_file", { path: "a.txt" }],
				["list_files", {}],
			]),
			answer("", [third]),
			answer("", [finish]),
		]);
		expect(await start().done).toEqual({ result: "done", summary: "Added a line." });
		expect(readFileSync(join(worktree, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
		expect(calls[1]!.messages.at(-1)).toMatchObject({
			role: "tool",
			content: [
				{ callId: "c0", content: "1\tone\n2\ttwo" },
				{ callId: "c1", content: "a.txt" },
			],
		});
		expect(steps.find((step) => step.type === "edit")).toMatchObject({
			path: "a.txt",
			diff: expect.stringContaining("+three"),
		});
		expect(steps).toContainEqual({ type: "said", text: "I'll look." });
		expect(steps.filter((step) => step.type === "usage")).toHaveLength(3);
		// The task names a.txt, so what is in it came along.
		expect(seen(calls[0])).toContain("1\\tone\\n2\\ttwo");
		// The history only grows: what was sent before is sent again, unchanged, so a prompt cache keeps working.
		expect(calls[2]!.messages.slice(0, calls[1]!.messages.length)).toEqual(calls[1]!.messages);
	});

	test("finish asks for the checks once, and for a change", async () => {
		const { start, calls } = desk(
			[
				answer("", [finish]),
				answer("", [third]),
				answer("", [finish]),
				answer("", [["run", { command: "grep -q three a.txt" }]]),
				answer("", [finish]),
			],
			{ project: { checks: "grep -q three a.txt" } },
		);
		expect(await start().done).toMatchObject({ result: "done" });
		expect(seen(calls[1])).toContain("Nothing in the project has changed");
		expect(seen(calls[3])).toContain("The checks haven't passed since your last change");
		expect(seen(calls[4])).toContain("Exit code 0.");
	});

	test("saying it is done without doing anything goes to a person", async () => {
		const { start } = desk([answer("", [finish]), answer("", [finish])]);
		expect(await start().done).toEqual({
			result: "stuck",
			why: "It changed nothing. It says: Added a line.",
		});
	});

	test("stops in the middle, and goes on from the saved history", async () => {
		const at = desk([
			answer("", [third]),
			() => {
				at.stop.abort();
				return answer("", [["run", { command: "sleep 5" }]]);
			},
			answer("", [finish]),
		]);
		expect(await at.start().done).toEqual({ result: "stopped" });
		const next = at.start({ id: "r2", session: at.session(), signal: new AbortController().signal });
		expect(await next.done).toMatchObject({ result: "done" });
		const { messages } = at.calls.at(-1)!;
		expect(seen({ messages })).toContain("Changed a.txt.");
		expect(seen({ messages })).toContain("You were interrupted");
		// Every call has its answer, or a provider refuses the whole history.
		const parts = messages.flatMap((message) => message.content);
		expect(parts.filter((part) => part.type === "tool_result")).toHaveLength(
			parts.filter((part) => part.type === "tool_call").length,
		);
	});

	test("a question ends the run, and the answer goes on in the same history", async () => {
		const at = desk([
			answer("", [["ask_person", { question: "Three or tres?" }]]),
			answer("", [third]),
			answer("", [finish]),
		]);
		expect(await at.start().done).toEqual({ result: "stuck", why: "Three or tres?" });
		await at.start({ id: "r2", session: at.session(), feedback: "A person says:\nthree" }).done;
		expect(seen(at.calls[1])).toMatch(/Three or tres\?.*A person says:\\nthree/);
	});

	test("starts a fresh history when the context is full", async () => {
		const at = desk([
			answer("", [third], { input: 90_000 }),
			answer("One line is left to check.", [["read_file", { path: "a.txt" }]], { input: 91_000 }),
			answer("", [finish]),
		]);
		expect(await at.start().done).toMatchObject({ result: "done" });
		expect(seen(at.calls[1])).toContain("history is nearly full");
		const fresh = at.calls[2]!.messages;
		expect(fresh).toHaveLength(2);
		expect(seen({ messages: fresh })).toMatch(/Say three.*\+three.*One line is left to check/);
		const sessions = at.hub.db.all("SELECT DISTINCT session FROM agent_history");
		expect(sessions).toEqual([{ session: at.session() }]);
	});

	test("work sent back twice goes to a better model with a fresh history", async () => {
		const at = desk([answer("", [third]), answer("", [finish]), answer("", [finish]), answer("", [finish])]);
		addModel(at.hub, "cloud/better", { tier: 3, enabled: false });
		await at.start().done;
		addModel(at.hub, "cloud/better", { tier: 3 });
		await at.start({ id: "r2", session: at.session(), returned: 2, feedback: "test failed: x" }).done;
		expect(at.calls[2]).toMatchObject({ name: "better" });
		expect(at.calls[2]!.messages).toHaveLength(2);
		expect(seen(at.calls[2])).toContain("test failed: x");
	});

	test("keeps to its limits", async () => {
		const at = desk([answer("", [third]), answer("", [["read_file", { path: "a.txt" }]])]);
		at.hub.db.set("agents", { steps: 2 });
		expect(await at.start().done).toMatchObject({ result: "stuck", why: expect.stringContaining("2 steps") });
	});

	test("words without a tool are answered, then given up on", async () => {
		const at = desk([answer("I would edit it."), answer("Like so."), answer("Done.")]);
		expect(await at.start().done).toMatchObject({ result: "stuck", why: expect.stringContaining("Done.") });
		expect(seen(at.calls[1])).toContain("You called no tool");
	});

	test("the same step over and over ends it", async () => {
		const same = answer("", [["read_file", { path: "nope.txt" }]]);
		const at = desk([same, same, same, same, same, same]);
		expect(await at.start().done).toMatchObject({
			result: "stuck",
			why: expect.stringContaining("nope.txt"),
		});
		expect(seen(at.calls[3])).toContain("Try something else");
	});

	test("a call that was cut off is not run", async () => {
		const at = desk([
			answer("", [["write_file", { path: "b.txt", content: "half" }]], { stop: "length" }),
			answer("", [third]),
			answer("", [finish]),
		]);
		await at.start().done;
		expect(existsSync(join(at.worktree, "b.txt"))).toBe(false);
		expect(seen(at.calls[1])).toContain("your answer was cut off");
	});

	test("a file it never looked at isn't replaced at the first try", async () => {
		const over = answer("", [["write_file", { path: "./a.txt", content: "three\n" }]]);
		const at = desk([over, over, answer("", [["read_file", { path: "a.txt" }]]), answer("", [finish])]);
		await at.start().done;
		expect(seen(at.calls[1])).toMatch(/Not written: \.\/a\.txt exists.*one\\ntwo/);
		expect(readFileSync(join(at.worktree, "a.txt"), "utf8")).toBe("three\n");
	});

	test("notes go into the project's memory and into the next brief", async () => {
		const at = desk([
			answer("", [["note", { claim: "a.txt is read by the printer.", files: "a.txt" }], third]),
			answer("", [finish]),
			answer("", [["recall", { query: "printer" }]]),
			answer("", [finish]),
		]);
		await at.start().done;
		await at.start({ id: "r2" }).done;
		expect(seen(at.calls[2])).toMatch(/What earlier work learned.*read by the printer/);
		expect(seen({ messages: at.calls[3]!.messages.slice(-1) })).toContain("printer");
		const [note] = await at.notes();
		at.left.push(
			answer("", [["check_note", { id: note!.piece.id, still_true: false, reason: "Nobody does." }]]),
		);
		at.left.push(answer("", [finish]));
		await at.start({ id: "r3" }).done;
		expect((await at.notes())[0]!.state).toBe("refuted");
	});

	test("tells its peers", async () => {
		const heard: unknown[] = [];
		const at = desk(
			[answer("", [["message", { to: "agent 2", text: "I have a.txt." }], third]), answer("", [finish])],
			{
				run: { say: (to, text) => (heard.push([to, text]) ? ["Agent 2"] : []) },
			},
		);
		await at.start().done;
		expect(heard).toEqual([["Agent 2", "I have a.txt."]]);
		expect(seen(at.calls[1])).toContain("Sent to Agent 2.");
	});

	test("a message reaches it at the next step, and holds up finishing", async () => {
		const at = desk([
			answer("", [third]),
			() => {
				working.message("person", "Also greet.");
				return answer("", [finish]);
			},
			answer("", [finish]),
		]);
		const working = at.start();
		await working.done;
		expect(seen(at.calls[2])).toMatch(/a message came in.*Message from the person:\\nAlso greet\./);
	});

	test("says what is missing", async () => {
		const at = desk([], { model: false });
		const project = { model: "auto" } as Project;
		expect(await hubWorker.missing(at.hub, project)).toContain("Models page");
		addModel(at.hub, "cloud/mute", { tools: false });
		expect(await hubWorker.missing(at.hub, project)).toContain("cloud/mute isn't marked as one");
		addModel(at.hub, "cloud/good");
		expect(await hubWorker.missing(at.hub, project)).toBeNull();
		expect(await hubWorker.missing(at.hub, { model: "cloud/mute" } as Project)).toContain("cloud/mute");
		at.hub.db.set("mode", "local");
		expect(await hubWorker.missing(at.hub, project)).toContain("no model on this machine can use tools");
	});

	test("without a sandbox a command waits for a yes, and the project's checks don't", async () => {
		const before = process.env.PATH;
		const at = desk(
			[
				answer("", [["run", { command: "echo asked > b.txt" }]]),
				answer("", [["run", { command: "test -f b.txt" }]]),
				answer("", [finish]),
			],
			{ project: { checks: "test -f b.txt" } },
		);
		// git is still needed, bwrap must not be found.
		const bin = join(at.hub.home, "bin");
		mkdirSync(bin);
		symlinkSync(execFileSync("which", ["git"]).toString().trim(), join(bin, "git"));
		process.env.PATH = bin;
		onTestFinished(() => {
			process.env.PATH = before;
		});
		const { done } = at.start();
		await expect
			.poll(() => at.steps.find((step) => step.type === "approval"), { timeout: 10_000 })
			.toBeTruthy();
		expect(existsSync(join(at.worktree, "b.txt"))).toBe(false);
		const { answer: reply, waiting } = await import("../../src/server/agents/approve.ts");
		expect(waiting(at.hub)).toMatchObject([
			{ command: "echo asked > b.txt", why: expect.stringContaining("bubblewrap") },
		]);
		reply(at.hub, waiting(at.hub)[0]!.id, "yes");
		expect(await done).toMatchObject({ result: "done" } satisfies Partial<Ended>);
		expect(at.steps.filter((step) => step.type === "approval")).toHaveLength(1);
	});
});

describe("files", () => {
	const place = () => desk([]).worktree;

	test("no path leads out of the worktree or into .git", () => {
		const root = place();
		symlinkSync("/etc", join(root, "out"));
		symlinkSync("/nowhere/at/all", join(root, "dangling"));
		symlinkSync(".git", join(root, "sneaky"));
		symlinkSync("a.txt", join(root, "fine"));
		for (const path of [
			"../x",
			"/etc/passwd",
			"out/passwd",
			"out/new/file",
			"dangling",
			".git",
			"src/../.GIT/config",
			"sneaky",
		])
			expect(() => confine(root, path), path).toThrow();
		expect(confine(root, "fine")).toBe(join(root, "a.txt"));
		expect(confine(root, "new/dir/file.ts")).toBe(join(root, "new/dir/file.ts"));
		expect(confine(root, ".gitignore")).toBe(join(root, ".gitignore"));
	});

	test("edit says what is wrong when the text doesn't match", async () => {
		const root = place();
		const body = "function a() {\n\treturn 1;\n}\nfunction b() {\n\treturn 1;\n}\n";
		writeFileSync(join(root, "f.js"), body);
		const go = (old: string, next: string, all = false) => edit(root, "f.js", old, next, all);
		await expect(go("\treturn 1;", "\treturn 2;")).rejects.toThrow("2 times, at lines 2, 5");
		await expect(go("  function a() {\n  return 1;", "x")).rejects.toThrow("function a() {\n\treturn 1;");
		await expect(go("function a() {\n\treturn 9;\n", "x")).rejects.toThrow(
			"This part is closest, from line 1:\nfunction a() {",
		);
		await expect(go("nothing like it", "x")).rejects.toThrow("not text you want to add");
		await expect(edit(root, "g/a.txt", "x", "y", false)).rejects.toThrow("Did you mean a.txt?");
		expect(readFileSync(join(root, "f.js"), "utf8")).toBe(body);
		// Copied together with the line numbers.
		await go("1\tfunction a() {\n2\t\treturn 1;", "1\tfunction a() {\n2\t\treturn 2;");
		expect(readFileSync(join(root, "f.js"), "utf8")).toBe(body.replace("1;", "2;"));
		// The same with a space for the tab, and all of it on one line, as Qwen3 1.7B does.
		await go("4 function b() {", "4 function b(x) {");
		expect(readFileSync(join(root, "f.js"), "utf8")).toContain("\nfunction b(x) {\n");
		await expect(go("4 function b(x) {", "4 function b() { 5   return 3; 6 } 7")).rejects.toThrow(
			"without any numbers",
		);
		await expect(go("6}", "6}\nx")).rejects.toThrow("starts with the line number 6");
	});

	test("a file sent on one line, or with line numbers, is written as it was meant", () => {
		const file = 'a("x\\t");\n\tb();\n\nc();\n';
		expect(plainText(JSON.stringify(file).slice(1, -1))).toBe(file);
		const numbers = 'a("x\\t");\n\tb();\n\nc();'.split("\n").map((line, i) => `${i + 1}\t${line}`);
		expect(plainText(numbers.join("\n"))).toBe(file);
		for (const fine of ['print("a\\nb\\nc\\n")', "1 egg\n3 cups\n4 pans\n", "a\n"])
			expect(plainText(fine)).toBe(fine);
	});

	test("text to take out is found however its lines are broken, and only as whole lines", async () => {
		const root = place();
		writeFileSync(join(root, "f.js"), "function a() {\n\treturn 1;\n}\n\nfunction b() {\n\treturn 2;\n}\n");
		await edit(root, "f.js", "function b() { return 2; }", "", false);
		expect(readFileSync(join(root, "f.js"), "utf8")).toBe("function a() {\n\treturn 1;\n}\n\n");
		await expect(edit(root, "f.js", "a() { return 1; }", "", false)).rejects.toThrow(
			"Nothing in `old` is in",
		);
	});

	test("line breaks that were written out are made real in an edit, and those in quotes stay", async () => {
		const root = place();
		writeFileSync(join(root, "f.py"), "def a():\n    return 1\n");
		await edit(root, "f.py", "def a():\\n    return 1", 'def a():\\n    b = "x"\\n    return b', false);
		expect(readFileSync(join(root, "f.py"), "utf8")).toBe('def a():\n    b = "x"\n    return b\n');
		await edit(root, "f.py", '"x"', '"\\n\\n\\n"', false);
		expect(readFileSync(join(root, "f.py"), "utf8")).toContain('b = "\\n\\n\\n"\n');
	});

	test("an edit that was made already isn't made twice", async () => {
		const root = place();
		const body = "function a() {\n\treturn 1;\n}\n";
		writeFileSync(join(root, "f.js"), body);
		const [old, next] = [body, `${body}\nfunction b() {\n\treturn 2;\n}\n`];
		await edit(root, "f.js", old, next, false);
		await expect(edit(root, "f.js", old, next, false)).rejects.toThrow("has `new` already, from line 1");
		// Also with spaces for tabs, and when `old` is gone.
		const spaces = (text: string) => text.replaceAll("\t", "  ");
		await expect(edit(root, "f.js", spaces(old), spaces(next), true)).rejects.toThrow("already");
		await edit(root, "f.js", "\treturn 1;", "\treturn 10;", false);
		await expect(edit(root, "f.js", "  return 1;", "  return 10;", false)).rejects.toThrow(
			"has `new` already, from line 2, and `old` is gone",
		);
		expect(readFileSync(join(root, "f.js"), "utf8")).toBe(next.replace("1;", "10;"));
	});

	test("when the text to replace isn't there, the closest place and what differs are said", async () => {
		const root = place();
		writeFileSync(
			join(root, "f.js"),
			"function a() {\n\treturn 1;\n}\n\nfunction b(x) {\n\treturn x * 2;\n}\n",
		);
		const wrong = edit(root, "f.js", "}\n\nfunction b(x) {\n\treturn x + x;\n}", "x", false);
		await expect(wrong).rejects.toThrow(/from line 1:[\s\S]*\nfunction b\(x\) \{\n\treturn x \* 2;/);
		await expect(wrong).rejects.toThrow("Line 6 is not what you wrote, which was: return x + x;");
	});

	test("edit takes spaces for the file's tabs, when it is clear what was meant", async () => {
		const root = place();
		writeFileSync(join(root, "f.js"), "function a() {\n\treturn 1;\n}\nfunction b() {\n\treturn 2;\n}\n");
		const { said } = await edit(
			root,
			"f.js",
			"function a() {\n  return 1;\n}\n",
			"function a() {\n  if (x) {\n    return 3;\n  }\n  return 1;\n}\n",
			false,
		);
		expect(said).toContain("spaces or tabs");
		expect(readFileSync(join(root, "f.js"), "utf8")).toBe(
			"function a() {\n\tif (x) {\n\t\treturn 3;\n\t}\n\treturn 1;\n}\nfunction b() {\n\treturn 2;\n}\n",
		);
	});

	test("lines deleted that way leave no empty one behind", async () => {
		const root = place();
		writeFileSync(join(root, "f.py"), "a\n\tb\nc\n");
		await edit(root, "f.py", "  b\n", "", false);
		expect(readFileSync(join(root, "f.py"), "utf8")).toBe("a\nc\n");
	});

	test("keeps Windows line ends, the file's mode, and other links to the same file", async () => {
		const root = place();
		writeFileSync(join(root, "w.sh"), "a\r\nb\r\n", { mode: 0o755 });
		linkSync(join(root, "w.sh"), join(root, "store"));
		await edit(root, "w.sh", "a\nb", "a\nc", false);
		expect(readFileSync(join(root, "w.sh"), "utf8")).toBe("a\r\nc\r\n");
		expect(readFileSync(join(root, "store"), "utf8")).toBe("a\r\nb\r\n");
		expect(statSync(join(root, "w.sh")).mode & 0o777).toBe(0o755);
	});

	test("long answers are cut and say how to go on", async () => {
		const root = place();
		await write(root, "long.txt", Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n"));
		const part = await read(root, "long.txt", 100, 500, 300);
		expect(part).toMatch(/^100\tline 100\n[\s\S]*Lines 100 to 12\d of 500\. Go on with start: 12\d\.$/);
		expect(await search(root, { pattern: "line" }, 300)).toMatch(/of 500 matches/);
		for (let i = 0; i < 60; i++) await write(root, `many/${i % 3}/${i}.txt`, "x");
		expect(await list(root, ".", 200)).toContain("many/0/ (20 files)");
	});

	test("search takes a regular expression, or the text itself when it isn't one", async () => {
		const root = place();
		await write(root, "s.js", "const x = f(1);\n");
		expect(await search(root, { pattern: "x = \\w\\(\\d" }, 1000)).toBe("s.js:1:const x = f(1);");
		expect(await search(root, { pattern: "f(1" }, 1000)).toBe("s.js:1:const x = f(1);");
		expect(await search(root, { pattern: "f(1)" }, 1000)).toBe("s.js:1:const x = f(1);");
		expect(await search(root, { pattern: "--open-files-in-pager=touch pwned" }, 1000)).toContain(
			"Nothing matches",
		);
	});

	test("a diff applies", () => {
		const before = "a\nb\nc\nd\ne\nf\ng\n";
		expect(diff(before, "a\nb\nc\nX\nY\ne\nf\ng\n")).toBe(
			"@@ -1,7 +1,8 @@\n a\n b\n c\n-d\n+X\n+Y\n e\n f\n g\n",
		);
		expect(diff("", "a\n")).toBe("@@ -0,0 +1,1 @@\n+a\n");
	});
});

test("understands calls the way small models write them", () => {
	const args = (name: string, given: unknown) => {
		const it = understand({ id: "1", name, args: given });
		return "problem" in it ? it.problem : { [it.name]: it.args };
	};
	expect(args("bash", { cmd: "ls" })).toEqual({ run: { command: "ls" } });
	expect(args("str_replace", { file_path: "a", old_str: "x", new_str: "" })).toEqual({
		edit_file: { path: "a", old: "x", new: "" },
	});
	expect(args("read_file", '{"path":"a"}')).toEqual({ read_file: { path: "a" } });
	expect(args("read_file", '{"path":"a')).toContain("not readable JSON");
	expect(args("write_file", { path: "a" })).toContain("write_file needs `content`");
	expect(args("constructor", {})).toContain("There is no tool constructor");
});
