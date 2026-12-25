import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { OperationRecord } from "../../src/gate/records";
import {
	MAX_LINES,
	makeReport,
	monthRange,
	monthsUntil,
	type Report,
} from "../../src/shared/report";
import { Person } from "./client";
import { FakeConnector } from "./fake-connector";

const usePlan = (workspaceId: string, plan: string) =>
	env.DB.prepare("INSERT INTO subscriptions VALUES (?, ?, ?, 'month', 'active', 0, 0, 0, 0)")
		.bind(`sub-${workspaceId}`, workspaceId, plan)
		.run();
const thisMonth = () => new Date().toISOString().slice(0, 7);

const record = (change: Partial<OperationRecord>): OperationRecord => ({
	id: crypto.randomUUID(),
	serverId: "s",
	serverName: "web-1",
	askedBy: "Claude",
	operation: { kind: "file.write", path: "/srv/a", content: "SECRET" },
	state: "done",
	summary: "Write /srv/a",
	plan: null,
	planHash: null,
	answer: null,
	decidedBy: "Ann",
	undoable: true,
	undoneBy: null,
	undoes: null,
	createdAt: 1000,
	updatedAt: 1000,
	...change,
});

describe("what is in it", () => {
	it("counts each operation once, and lists changes and refusals without contents", () => {
		const look = { kind: "host.info" } as const;
		const { counts, lines } = makeReport("2026-01", [
			record({ createdAt: 9, undoneBy: "u" }),
			record({ createdAt: 8, decidedBy: null }),
			record({ createdAt: 10, operation: { kind: "undo", operationId: "x" } }),
			record({ createdAt: 7, state: "denied" }),
			record({ createdAt: 6, state: "expired", decidedBy: null }),
			record({ createdAt: 5, state: "failed" }),
			record({ createdAt: 4, state: "waiting", decidedBy: null }),
			record({ createdAt: 3, state: "refused", decidedBy: null }),
			record({ createdAt: 2, state: "refused", decidedBy: null, operation: look }),
			record({ createdAt: 1, decidedBy: null, operation: look }),
		]);
		expect(counts).toEqual({
			looks: 1,
			made: 2,
			approved: 1,
			byRule: 1,
			undone: 1,
			denied: 1,
			refused: 2,
			expired: 1,
			failed: 1,
			open: 1,
		});
		expect(lines.map(({ at }) => at)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(lines.filter(({ undone }) => undone)).toHaveLength(1);
		expect(JSON.stringify(lines)).not.toContain("SECRET");
	});
	it("stops at a number of lines and says how many are left", () => {
		const many = Array.from({ length: MAX_LINES + 3 }, () => record({}));
		const { counts, lines, more } = makeReport("2026-01", many);
		expect([counts.made, lines.length, more]).toEqual([MAX_LINES + 3, MAX_LINES, 3]);
	});
	it("knows where months begin and end, over the year too", () => {
		expect(monthRange("2026-12")).toEqual({
			since: Date.UTC(2026, 11, 1),
			until: Date.UTC(2027, 0, 1),
		});
		for (const bad of ["", "2026-13", "2026-1", "26-01", "2026-01-01"]) {
			expect(monthRange(bad)).toBeNull();
		}
		expect(monthsUntil(Date.UTC(2026, 0, 31, 23), 3)).toEqual(["2026-01", "2025-12", "2025-11"]);
	});
});

describe("GET /gate/report", () => {
	it("comes with the Agency plan, to members only", async () => {
		const owner = new Person();
		const id = await owner.signUp("Ann");
		const path = `/workspaces/${id}/gate/report?month=${thisMonth()}`;
		expect(await owner.call("GET", path)).toMatchObject({
			status: 409,
			data: { error: "Reports come with the Agency plan." },
		});
		await usePlan(id, "agency");
		expect((await owner.call("GET", path)).status).toBe(200);
		expect((await owner.call("GET", path.replace(thisMonth(), "soon"))).status).toBe(400);
		const stranger = new Person();
		await stranger.signUp("Dan");
		expect((await stranger.call("GET", path)).status).toBe(404);
	});

	it("has the month's operations of one server or all, and of no other workspace", async () => {
		const owner = new Person();
		const id = await owner.signUp("Ann");
		await usePlan(id, "agency");
		const web = await FakeConnector.enroll(id, "web-1");
		const db = await FakeConnector.enroll(id, "db-1");
		await web.connect();
		await web.propose();
		await db.ask({ kind: "file.delete", path: "/srv/b" });
		const other = new Person();
		const elsewhere = await FakeConnector.enroll(await other.signUp("Dan"), "theirs");
		await elsewhere.ask({ kind: "file.delete", path: "/srv/c" });

		const get = async (query: string) =>
			(await owner.call<Report>("GET", `/workspaces/${id}/gate/report?${query}`)).data;
		const all = await get(`month=${thisMonth()}`);
		expect(all.counts.open).toBe(2);
		expect(all.lines.map(({ server }) => server).sort()).toEqual(["db-1", "web-1"]);
		const one = await get(`month=${thisMonth()}&serverId=${web.server.id}`);
		expect(one.lines).toMatchObject([{ server: "web-1", askedBy: "Claude", state: "waiting" }]);
		expect((await get("month=2025-01")).lines).toEqual([]);
		const theirs = await get(`month=${thisMonth()}&serverId=${elsewhere.server.id}`);
		expect(theirs.lines).toEqual([]);
	});
});
