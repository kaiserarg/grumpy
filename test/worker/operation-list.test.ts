import { expect, it } from "vitest";
import type { OperationRecord } from "../../src/gate/records";
import {
	append,
	applyChange,
	matches,
	refreshed,
	withNews,
} from "../../src/web/lib/operation-list";

const make = (createdAt: number, more: Partial<OperationRecord> = {}): OperationRecord => ({
	id: `op${createdAt}`,
	serverId: "s1",
	serverName: "web",
	askedBy: "Claude",
	operation: { kind: "file.delete", path: "/srv/a" },
	state: "waiting",
	summary: "Delete /srv/a",
	plan: null,
	planHash: null,
	answer: null,
	decidedBy: null,
	undoable: false,
	undoneBy: null,
	undoes: null,
	createdAt,
	updatedAt: createdAt,
	...more,
});
const page = (more: boolean, ...times: number[]) => ({
	more,
	operations: times.map((at) => make(at)),
});
const times = (list: { operations: OperationRecord[] }) =>
	list.operations.map(({ createdAt }) => createdAt);

it("puts a new operation in its place, and changes one that is there", () => {
	expect(times(applyChange(page(true, 9, 5), make(7), {}))).toEqual([9, 7, 5]);
	const done = applyChange(page(true, 9, 5), make(5, { state: "done", updatedAt: 20 }), {});
	expect(done.operations.map(({ state }) => state)).toEqual(["waiting", "done"]);
	expect(times(applyChange(page(false), make(7), {}))).toEqual([7]);
});

it("leaves out what no longer fits the filter", () => {
	const done = make(5, { state: "done", updatedAt: 20 });
	expect(times(applyChange(page(false, 9, 5), done, { states: ["waiting"] }))).toEqual([9]);
	expect(times(applyChange(page(false, 9), done, { states: ["waiting"] }))).toEqual([9]);
});

it("ignores news that is older than what is known", () => {
	const known = { more: false, operations: [make(5, { state: "done", updatedAt: 20 })] };
	const late = make(5, { updatedAt: 10 });
	expect(applyChange(known, late, {})).toBe(known);
	expect(applyChange(known, late, { states: ["done"] })).toBe(known);
});

it("adds something older than the loaded pages only when there are no more pages", () => {
	expect(times(applyChange(page(true, 9, 5), make(2), {}))).toEqual([9, 5]);
	expect(times(applyChange(page(false, 9, 5), make(2), {}))).toEqual([9, 5, 2]);
});

it("joins pages without repeating or hiding a gap", () => {
	expect(times(append(page(true, 9, 5), page(false, 5, 2)))).toEqual([9, 5, 2]);
	// The new first page reaches into the old ones.
	expect(times(refreshed(page(true, 9, 7, 5, 3), page(true, 11, 9, 7)))).toEqual([11, 9, 7, 5, 3]);
	// It doesn't, so what lies between is unknown.
	expect(refreshed(page(false, 5, 3), page(true, 11, 9))).toEqual(page(true, 11, 9));
	// What is gone from the server goes from the page.
	expect(times(refreshed(page(false, 9, 7, 5), page(false, 9, 5)))).toEqual([9, 5]);
	expect(times(refreshed(page(false, 9), page(false)))).toEqual([]);
});

it("tells an agent from a person of the same name", () => {
	const agent = { id: "t1", name: "Claude" };
	expect(matches(make(1), { agent })).toBe(true);
	expect(matches(make(1, { askedBy: "Codex" }), { agent })).toBe(false);
	const undo = make(1, { operation: { kind: "undo", operationId: "op0" } });
	expect(matches(undo, { agent })).toBe(false);
	expect(matches(make(1), { serverId: "s2" })).toBe(false);
	expect(matches(make(1), { changes: true })).toBe(true);
	expect(matches(make(1, { operation: { kind: "host.info" } }), { changes: true })).toBe(false);
});

it("keeps the plan when news comes without it, but never one that isn't the news's own", () => {
	const plan = { summary: "Delete /srv/a" } as OperationRecord["plan"];
	const known = make(1, { plan, planHash: "h1", updatedAt: 5 });
	const news = make(1, { planHash: "h1", state: "approved", updatedAt: 6 });
	expect(withNews(known, news)).toMatchObject({ plan, state: "approved" });
	expect(withNews(known, { ...news, planHash: "h2" }).plan).toBeNull();
	expect(withNews(known, { ...news, updatedAt: 4 })).toBe(known);
	expect(withNews(known, { ...news, id: "other" })).toBe(known);
});
