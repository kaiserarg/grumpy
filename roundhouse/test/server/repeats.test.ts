import { expect, test } from "vitest";
import { boardOf } from "../../src/server/board/board.ts";
import { makeDue } from "../../src/server/board/repeats.ts";
import { addProject, projectBy, set, taskNumber, tasks } from "../../src/server/board/store.ts";
import { notNow } from "../../src/server/board/when.ts";
import type { Hub } from "../../src/server/hub.ts";
import { addQuota } from "../../src/server/quota/quotas.ts";
import { clockAt, nextAt } from "../../src/server/quota/windows.ts";
import type { Project } from "../../src/shared/board.ts";
import type { Repeat } from "../../src/shared/repeats.ts";
import { fakeWorker, repo, until } from "./board.ts";
import { testApp, testHub } from "./helpers.ts";

const zone = "Europe/Zurich";
const next = (days: string, clock: string, now: string) =>
	new Date(nextAt(days, clock, Date.parse(now), zone)).toISOString();

test("the next time is on the person's clock, also over the change to summer time", () => {
	// A Friday, 10:00 in Zurich.
	const friday = "2026-12-25T09:00:00Z";
	expect(next("1234567", "11:00", friday)).toBe("2026-12-25T10:00:00.000Z");
	expect(next("1234567", "10:00", friday)).toBe("2026-12-26T09:00:00.000Z");
	expect(next("12345", "09:00", friday)).toBe("2026-12-28T08:00:00.000Z");
	expect(next("5", "10:00", friday)).toBe("2027-01-01T09:00:00.000Z");
	// Midnight there is the day before in UTC.
	expect(next("6", "00:15", friday)).toBe("2026-12-25T23:15:00.000Z");
	// 02:30 doesn't exist on 28 March 2027, and exists again the day after.
	expect(next("7", "02:30", "2027-03-27T12:00:00Z")).toBe("2027-03-28T01:30:00.000Z");
	expect(next("1", "02:30", "2027-03-28T12:00:00Z")).toBe("2027-03-29T00:30:00.000Z");
	expect(clockAt(Date.parse(friday), zone)).toBe("10:00");
});

function clock(start: string) {
	const at = { now: new Date(start) };
	return { at, now: () => at.now };
}
const project = (hub: Hub) => {
	hub.db.set("time_zone", zone);
	return addProject(hub, "/nowhere/timetable", { target: "main" }).id;
};

test("a due task is made once, not piled up, and once for all the times that were missed", async () => {
	const { at, now } = clock("2026-12-25T09:00:00Z");
	const { hub, call } = await testApp({ now });
	const id = project(hub);
	const json = {
		title: "Update the dependencies",
		doneWhen: "Nothing is outdated.",
		days: "1234567",
		at: "02:00",
	};
	const made = (await (await call(`/api/repeats/of/${id}`, { json })).json()) as Repeat;
	expect(made.nextAt).toBe("2026-12-26T01:00:00.000Z");
	makeDue(hub);
	expect(tasks(hub, id)).toHaveLength(0);

	at.now = new Date("2026-12-26T01:00:10Z");
	makeDue(hub);
	makeDue(hub);
	expect(tasks(hub, id)).toMatchObject([
		{ title: json.title, doneWhen: json.doneWhen, state: "ready", madeBy: "repeat" },
	]);

	// Not finished by the next night: that night is left out.
	at.now = new Date("2026-12-27T01:00:10Z");
	makeDue(hub);
	expect(tasks(hub, id)).toHaveLength(1);
	expect((await call(`/api/repeats/${made.id}/now`, { method: "POST" })).status).toBe(409);

	// The hub was off for a week.
	set(hub, taskNumber(hub, id, 1).id, { state: "landed" });
	at.now = new Date("2027-01-03T08:00:00Z");
	makeDue(hub);
	makeDue(hub);
	expect(tasks(hub, id)).toHaveLength(2);
	const { repeats } = (await (await call(`/api/repeats/of/${id}`)).json()) as { repeats: Repeat[] };
	expect(repeats[0]).toMatchObject({
		nextAt: "2027-01-04T01:00:00.000Z",
		last: { number: 2, state: "ready" },
	});
});

test("one that was off starts counting when it is turned on, and what makes no sense is refused", async () => {
	const { at, now } = clock("2026-12-25T09:00:00Z");
	const { hub, call } = await testApp({ now });
	const id = project(hub);
	const json = { title: "Tidy", days: "5", at: "11:00" };
	const { id: one } = (await (await call(`/api/repeats/of/${id}`, { json })).json()) as Repeat;
	const change = (json: object) => call(`/api/repeats/${one}`, { method: "PATCH", json });
	await change({ enabled: false });
	at.now = new Date("2027-01-20T09:00:00Z");
	makeDue(hub);
	await change({ enabled: true });
	makeDue(hub);
	expect(tasks(hub, id)).toHaveLength(0);
	for (const wrong of [
		{ days: "" },
		{ days: "11" },
		{ days: "8" },
		{ at: "24:00" },
		{ at: "2:00" },
		{ title: " " },
	])
		expect((await change(wrong)).status, JSON.stringify(wrong)).toBe(400);
	expect((await call("/api/repeats/of/nothing", { json })).status).toBe(404);
	await call(`/api/board/projects/${id}`, { method: "DELETE" });
	expect((await change({ enabled: true })).status).toBe(404);
});

test("agents start only between two times, also over midnight", () => {
	const { at, now } = clock("2026-12-25T09:00:00Z");
	const { hub } = testHub({ now });
	const id = project(hub);
	const may = (starts: string, utc: string) => {
		at.now = new Date(`2026-12-25T${utc}:00Z`);
		return notNow(hub, { id, starts }, "hub") === null;
	};
	expect(may("22:00-07:00", "09:00")).toBe(false);
	expect(may("22:00-07:00", "20:59")).toBe(false);
	expect(may("22:00-07:00", "21:00")).toBe(true);
	expect(may("22:00-07:00", "05:59")).toBe(true);
	expect(may("22:00-07:00", "06:00")).toBe(false);
	expect(may("12:00-13:00", "11:30")).toBe(true);
	expect(may("12:00-13:00", "12:00")).toBe(false);
	expect(notNow(hub, { id, starts: "12:00-13:00" }, "hub")).toBe("They start between 12:00 and 13:00.");
});

test("on use that would be lost, agents start only shortly before a reset with a lot left", () => {
	const { at, now } = clock("2026-12-21T09:00:00Z");
	const { hub } = testHub({ now });
	const id = project(hub);
	const why = () => notNow(hub, { id, starts: "spare" }, "claude-code");
	expect(why()).toContain("its logs aren't read");
	hub.db.set("logs", { "claude-code": true });
	expect(why()).toContain("No limit on Claude Code has a time when it resets");
	addQuota(hub, {
		label: "",
		scope: { type: "source", id: "claude-code" },
		unit: "tokens",
		amount: 1000,
		span: "week",
		hard: false,
		enabled: true,
		resetsAt: "2026-12-28T09:00:00Z",
	});
	expect(why()).toContain("They wait until");
	at.now = new Date("2026-12-27T20:00:00Z");
	expect(why()).toBeNull();
	// The hub's own agents don't draw on that plan.
	expect(notNow(hub, { id, starts: "spare" }, "hub")).toContain("No limit in tokens or requests");
	hub.db.run(
		`INSERT INTO ledger (at, source, source_ref, model, provider, who_type, who_id, input, status)
			VALUES (?, 'claude-code', 'x', 'm', 'anthropic', 'app', 'claude-code', 900, 'ok')`,
		at.now.toISOString(),
	);
	expect(why()).toContain("They wait until");
	expect(projectBy(hub, id).starts).toBe("any");
});

test("the board holds to it: nobody claims outside the hours, and it says why", async () => {
	const { at, now } = clock("2026-12-25T09:00:00Z");
	const { worker, runs } = fakeWorker(() => undefined);
	const path = repo();
	const { hub, call } = await testApp({ now, workers: { hub: worker } });
	hub.db.set("time_zone", zone);
	const board = boardOf(hub);
	board.start();
	const json = { path, agents: 1, starts: "22:00-07:00" };
	const { id } = (await (await call("/api/board/projects", { json })).json()) as Project;
	await call(`/api/board/projects/${id}/tasks`, { json: { title: "Map view" } });
	await until("it says why", () => board.idle(id) === "They start between 22:00 and 07:00.");
	expect(runs).toHaveLength(0);
	at.now = new Date("2026-12-25T21:00:00Z");
	board.kick();
	await until("an agent has it", () => runs.length === 1);
	const wrong = { method: "PATCH", json: { starts: "22:00-22:00" } };
	expect((await call(`/api/board/projects/${id}`, wrong)).status).toBe(400);
});
