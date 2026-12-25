import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminLogLine, List, Overview, Problem, ProblemDetails } from "../../src/shared/admin";
import { scrub, storeProblem } from "../../src/worker/problems";
import { Person } from "./client";

const problem = { place: "/w/abc/settings", message: "TypeError: x is undefined", stack: "at f" };
const stored = async () =>
	(await env.DB.prepare("SELECT * FROM problems ORDER BY last_at").all<Record<string, unknown>>())
		.results;
beforeEach(async () => void (await env.DB.prepare("DELETE FROM problems").run()));

describe("problems", () => {
	it("counts the same one up, and brings a fixed one back", async () => {
		const boss = new Person();
		await boss.signUp("Boss", { email: "boss@example.com" });
		await env.DB.prepare("UPDATE users SET confirmed_email = email WHERE name = 'Boss'").run();
		const visitor = new Person();
		for (let i = 0; i < 3; i++) {
			expect((await visitor.call("POST", "/problems", problem)).status).toBe(201);
		}
		const list = async (show = "") =>
			(await boss.call<List<Problem>>("GET", `/admin/problems?show=${show}`)).data.items;
		const [only, ...others] = await list();
		expect(others).toEqual([]);
		expect(only).toMatchObject({ source: "browser", place: problem.place, count: 3 });
		const waiting = async () => (await boss.call<Overview>("GET", "/admin/overview")).data.problems;
		expect(await waiting()).toBe(1);

		const path = `/admin/problems/${only?.id}`;
		expect((await boss.call("POST", `${path}/fixed`)).status).toBe(200);
		expect(await list()).toEqual([]);
		expect(await list("fixed")).toHaveLength(1);
		expect(await waiting()).toBe(0);
		const log = await boss.call<List<AdminLogLine>>("GET", "/admin/log");
		expect(log.data.items[0]).toMatchObject({
			action: "problem.fixed",
			target: `“${problem.message}”`,
		});

		await visitor.call("POST", "/problems", problem);
		const { data } = await boss.call<ProblemDetails>("GET", path);
		expect(data).toMatchObject({ count: 4, fixedAt: null, stack: "at f" });
	});

	it("keeps out what could sign someone in or say who they are", async () => {
		const token = "0123456789abcdef".repeat(4);
		const id = crypto.randomUUID();
		await new Person().call("POST", "/problems", {
			place: `/reset/short-secret?next=/x#y`,
			message: `Failed for ann.lee+1@mail.example.com and ${id}`,
			stack: `at /join/${token}\nat https://app.test/assets/dropdown-menu-DDPA7MwX.js:1:2\nsk_test_${"a1".repeat(20)}`,
		});
		await storeProblem(env.DB, "browser", { ...problem, place: `/confirm/${token}` });
		const [first, second] = await stored();
		expect(first).toMatchObject({
			place: "/reset/[token]",
			message: "Failed for [email] and [id]",
			stack: "at /join/[id]\nat https://app.test/assets/dropdown-menu-DDPA7MwX.js:1:2\n[secret]",
		});
		expect(second?.place).toBe("/confirm/[token]");
		expect(scrub("TypeError: useWorkspace needs a page under /w/:workspaceId")).toContain("/w/:");
	});

	it("takes long texts in little time, and refuses what isn't a problem", async () => {
		const visitor = new Person();
		const long = { ...problem, message: "a-1@".repeat(5000), stack: "1a".repeat(50_000) };
		const start = Date.now();
		expect((await visitor.call("POST", "/problems", long)).status).toBe(201);
		expect(Date.now() - start).toBeLessThan(1000);
		for (const bad of ["a", "@", "a@", "a.", "a-", "1", "=a@.", " @a"]) {
			const before = Date.now();
			scrub(bad.repeat(20_000 / bad.length));
			expect([bad, Date.now() - before < 200]).toEqual([bad, true]);
		}
		const [row] = await stored();
		expect(`${row?.message}`.length).toBeLessThanOrEqual(500);
		expect(`${row?.stack}`.length).toBeLessThanOrEqual(4000);
		expect((await visitor.call("POST", "/problems", { place: "/" })).status).toBe(400);
	});

	it("can't be filled up from outside, and still keeps the server's own", async () => {
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
			 INSERT INTO problems (id, source, place, message, stack, first_at, last_at)
			 SELECT 'p' || i, 'browser', '/', 'M' || i, '', 0, 0 FROM n`,
		).run();
		const visitor = new Person();
		await visitor.call("POST", "/problems", problem);
		expect(await stored()).toHaveLength(500);
		await storeProblem(env.DB, "server", problem);
		expect(await stored()).toHaveLength(501);
		const statuses: number[] = [];
		for (let i = 0; i < 20; i++) {
			statuses.push((await visitor.call("POST", "/problems", problem)).status);
		}
		expect(statuses.at(-1)).toBe(429);
	});

	it("keeps a request that ended in a 500, by route and not by address", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Ann");
		vi.spyOn(console, "error").mockImplementation(() => {});
		await env.DB.prepare("ALTER TABLE activity RENAME TO activity_gone").run();
		try {
			expect((await owner.call("GET", `/workspaces/${workspace}/activity`)).status).toBe(500);
		} finally {
			await env.DB.prepare("ALTER TABLE activity_gone RENAME TO activity").run();
		}
		await vi.waitFor(async () => expect(await stored()).toHaveLength(1));
		expect((await stored())[0]).toMatchObject({
			source: "server",
			place: "GET /api/workspaces/:workspaceId/activity",
		});
		expect(JSON.stringify(await stored())).not.toContain(workspace);
	});
});
