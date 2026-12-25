// What the task page works out by itself, before anything is drawn.
import { expect, test } from "vitest";
import type { Landing, Project, Run, Step, Task, TaskDetail } from "../../src/shared/board.ts";
import { lampOf, stops } from "../../src/web/pages/task/line.ts";
import { hunks, pairs } from "../../src/web/pages/task/patch.ts";
import { fold, plain } from "../../src/web/pages/task/steps.ts";

const rows = (...steps: Step[]) =>
	steps.map((step, index) => ({ id: index + 1, run: "r", at: `2026-01-01T00:00:0${index % 10}.000Z`, step }));
const read = (id: string, ok = true): Step[] => [
	{ type: "tool", id, kind: "read", title: `Read ${id}` },
	{ type: "tool_done", id, ok, output: id },
];

test("a tool, its edits and its result are one thing", () => {
	const items = fold(
		rows(
			{ type: "tool", id: "a", kind: "edit", title: "Edit x.ts" },
			{ type: "edit", id: "a", path: "x.ts", diff: "@@ -1 +1 @@\n-a\n+b\n" },
			{ type: "said", text: "  " },
			{ type: "tool_done", id: "a", ok: false, code: 2, output: "\u001b[31mno\u001b[39m" },
			{ type: "tool_done", id: "unknown", ok: true, output: "" },
		),
	);
	expect(items).toMatchObject([
		{ type: "tool", ok: false, code: 2, output: "no", rows: 3, edits: [{ path: "x.ts" }] },
	]);
});

test("looks in a row become one line, but one that failed stays in sight", () => {
	const kinds = (...steps: Step[]) => fold(rows(...steps)).map((item) => item.type);
	expect(kinds(...read("a"), ...read("b"))).toEqual(["tool", "tool"]);
	expect(kinds(...read("a"), ...read("b"), ...read("c"))).toEqual(["looked"]);
	expect(kinds(...read("a"), ...read("b"), ...read("c", false), ...read("d"))).toEqual([
		"tool",
		"tool",
		"tool",
		"tool",
	]);
});

test("the same model twice is said once", () => {
	const model = (name: string): Step => ({ type: "model", model: name });
	expect(fold(rows(model("a"), model("a"), model("b"), model("a")))).toHaveLength(3);
});

test("terminal output without its controls", () => {
	expect(plain("10%\r50%\rdone\r\nnext\u001b]0;title\u0007!\u001b[2K")).toBe("done\nnext!");
});

const patch = `diff --git a/x b/x
--- a/x
+++ b/x
@@ -3,4 +3,5 @@ function a() {
 same
-const one = 1;
-gone
+const one = 2;
+--- not a header
+more
 last
\\ No newline at end of file
`;
test("a patch has the line numbers of both sides", () => {
	const [hunk, ...none] = hunks(patch);
	expect(none).toEqual([]);
	expect(hunk!.title).toBe("function a() {");
	expect(hunk!.lines.map(({ kind, old, now }) => [kind, old, now])).toEqual([
		["same", 3, 3],
		["cut", 4, null],
		["cut", 5, null],
		["add", null, 4],
		["add", null, 5],
		["add", null, 6],
		["same", 6, 7],
	]);
	expect(hunk!.lines[4]!.text).toBe("--- not a header");
	expect(pairs(hunk!.lines).map(([left, right]) => [left?.old, right?.now])).toEqual([
		[3, 3],
		[4, 4],
		[5, 5],
		[undefined, 6],
		[6, 7],
	]);
});

test("what changed inside a line is marked, unless all of it did", () => {
	const marks = (from: string, to: string) =>
		hunks(`@@ -1 +1 @@\n-${from}\n+${to}\n`)[0]!.lines.map(
			({ text, differs }) => differs && text.slice(...differs),
		);
	expect(marks("const one = 1;", "const one = 22;")).toEqual(["1", "22"]);
	// Whole words, or "const" to "let" would mark only "cons".
	expect(marks("aa", "aaa")).toEqual(["aa", "aaa"]);
	expect(marks("const one = 1;", "let one = 1;")).toEqual(["const", "let"]);
	expect(marks("import a", "return 5")).toEqual([undefined, undefined]);
});

const project = { checks: "make test", review: true, target: "main" } as Project;
const run = (id: string, more: Partial<Run> = {}): Run => ({
	id,
	task: 1,
	agent: "Agent 1",
	worker: "hub",
	model: null,
	startedAt: `2026-01-01T0${id}:00:00.000Z`,
	endedAt: `2026-01-01T0${id}:05:00.000Z`,
	result: "done",
	note: null,
	tokens: 0,
	cost: 0,
	unpriced: false,
	...more,
});
const task = (more: Partial<Task>) => ({ state: "ready", waitsFor: [], ...more }) as Task;
const landing = (more: Partial<Landing>) => ({ id: 1, run: "1", reason: null, ...more }) as Landing;
const line = (detail: Partial<TaskDetail>) =>
	stops(
		{ task: task({}), runs: [], calls: [], landings: [], messages: [], ...detail },
		project,
		Date.parse("2026-01-01T02:10:00.000Z"),
	).map(({ state, words }) => [state, words]);

test("the line says how far a task is", () => {
	expect(line({}).map(([state]) => state)).toEqual(["ahead", "ahead", "ahead", "ahead", "ahead"]);

	// The second try: what the checks said about the first one no longer counts.
	const second = run("2", { endedAt: null, result: null });
	const working = line({
		task: task({ state: "working", run: { ...second, last: null } }),
		runs: [second, run("1")],
		landings: [landing({ state: "failed", reason: "checks" })],
	});
	expect(working.slice(0, 3)).toEqual([
		["done", "Agent 1"],
		["now", "10 min, try 2"],
		["ahead", ""],
	]);

	const failed = line({ runs: [run("1")], landings: [landing({ state: "failed", reason: "conflict" })] });
	expect(failed[2]).toEqual(["bad", "Doesn't merge"]);

	const review = line({
		task: task({ state: "review", landing: landing({ state: "passed" }) }),
		runs: [run("1")],
		landings: [landing({ state: "passed" })],
	});
	expect(review.slice(1, 4)).toEqual([
		["done", "5 min"],
		["done", "Passed"],
		["now", "Waits for you"],
	]);

	const landed = line({
		task: task({ state: "landed", landedSha: "0123456789" }),
		runs: [run("1")],
		landings: [landing({ state: "landed" })],
	});
	expect(landed.every(([state]) => state === "done")).toBe(true);
	expect(landed[4]![1]).toBe("main, 0123456");
});

test("one lamp: what needs a person comes first", () => {
	expect(lampOf(task({ state: "working", approvals: 1 }), "")).toEqual(["look", "Asks to run a command"]);
	expect(lampOf(task({ stuck: "Which one?" }), "")).toEqual(["look", "Stuck"]);
	expect(lampOf(task({ waitsFor: [4] }), "#4")).toEqual(["idle", "Waits for #4"]);
	expect(lampOf(task({ state: "review", landing: landing({ state: "checking" }) }), "")[0]).toBe("work");
});
