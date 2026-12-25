import { expect, test } from "vitest";
import type { Task, TaskState } from "../../src/shared/board.ts";
import { beforeOf, byRank, needsPerson, placed } from "../../src/web/pages/board/order.ts";

const task = (id: number, state: TaskState, more: Partial<Task> = {}) =>
	({ id, state, rank: id, updatedAt: "2026-01-01", approvals: 0, stuck: null, landing: null, ...more }) as Task;
const list = [1, 2, 3, 4].map((id) => task(id, "ready"));
const ids = (tasks: Task[], state: TaskState) =>
	tasks
		.filter((one) => one.state === state)
		.sort(byRank)
		.map((one) => one.id);

test("a dropped card lands where the line was", () => {
	const drop = (moved: number, key: number, dropPosition: "before" | "after") =>
		ids(placed(list, moved, "ready", beforeOf(list, { key, dropPosition }, moved)), "ready");
	expect(drop(4, 1, "before")).toEqual([4, 1, 2, 3]);
	expect(drop(1, 2, "after")).toEqual([2, 1, 3, 4]);
	expect(drop(1, 4, "after")).toEqual([2, 3, 4, 1]);
	// "After 1" when 2 is the one being moved is where it already is.
	expect(drop(2, 1, "after")).toEqual([1, 2, 3, 4]);
	expect(drop(2, 2, "before")).toEqual([1, 2, 3, 4]);
	expect(drop(2, 2, "after")).toEqual([1, 2, 3, 4]);
});

test("a card from another column goes in between, first, last or alone", () => {
	const all = [...list, task(9, "idea")];
	expect(ids(placed(all, 9, "ready", 3), "ready")).toEqual([1, 2, 9, 3, 4]);
	expect(ids(placed(all, 9, "ready", 1), "ready")).toEqual([9, 1, 2, 3, 4]);
	expect(ids(placed(all, 9, "ready", null), "ready")).toEqual([1, 2, 3, 4, 9]);
	expect(ids(placed(all, 1, "working"), "working")).toEqual([1]);
	// The one it should go before is gone by now.
	expect(ids(placed(all, 9, "ready", 77), "ready")).toEqual([1, 2, 3, 4, 9]);
});

test("landed shows the newest first", () => {
	const landed = [task(1, "landed", { updatedAt: "2026-01-02" }), task(2, "landed", { updatedAt: "2026-01-03" })];
	expect(ids(landed, "landed")).toEqual([2, 1]);
	expect(ids(placed([...landed, task(3, "review")], 3, "landed"), "landed")[0]).toBe(3);
});

test("only what waits for a person is counted", () => {
	const review = (state: string) => task(1, "review", { landing: { state } as Task["landing"] });
	expect(needsPerson(review("checking"))).toBe(false);
	expect(needsPerson(review("passed"))).toBe(true);
	expect(needsPerson(review("failed"))).toBe(true);
	expect(needsPerson(task(1, "ready", { stuck: "Which one?" }))).toBe(true);
	expect(needsPerson(task(1, "working", { approvals: 1 }))).toBe(true);
	expect(needsPerson(task(1, "working"))).toBe(false);
});
