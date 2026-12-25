import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ActivityPage } from "../../src/shared/activity";
import type { Me } from "../../src/shared/schemas";
import { readActivity } from "../../src/worker/activity";
import { Person } from "./client";

const add = (workspace: string, user: string | null, action: string, details: object = {}) =>
	env.DB.prepare(
		"INSERT INTO activity (workspace_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, 1)",
	).bind(workspace, user, action, JSON.stringify(details));
const read = (person: Person, workspace: string, query = "") =>
	person.call<ActivityPage>("GET", `/workspaces/${workspace}/activity${query}`);
const idOf = async (person: Person) => (await person.call<Me>("GET", "/auth/me")).data.user.id;

describe("activity", () => {
	it("shows admins who did what, and nobody else", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Ann");
		const { data } = await owner.call<{ token: string }>(
			"POST",
			`/workspaces/${workspace}/invites`,
			{ role: "member" },
		);
		const member = new Person();
		await member.signUp("Bo", { invite: data.token });
		const { status, data: log } = await read(owner, workspace);
		expect(status).toBe(200);
		const lines = log.activity.map((line) => `${line.who} ${line.what}`);
		expect(lines[0]).toBe("Bo joined as a member");
		expect(lines.at(-1)).toBe("Ann created the workspace");
		expect(JSON.stringify(log)).not.toContain(data.token);

		expect((await read(member, workspace)).status).toBe(403);
		const stranger = new Person();
		await stranger.signUp("Cy");
		expect((await read(stranger, workspace)).status).toBe(404);
		expect((await read(new Person(), workspace)).status).toBe(401);
	});

	it("names people as they are called now, and forgets deleted accounts", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Di");
		const other = new Person();
		await other.signUp("Ed");
		const userId = await idOf(other);
		await env.DB.batch([
			add(workspace, userId, "member.left"),
			add(workspace, await idOf(owner), "member.role", { userId, role: "admin" }),
			add(workspace, null, "billing.failed"),
		]);
		const lines = async () =>
			(await read(owner, workspace)).data.activity.slice(0, 3).map((line) => [line.who, line.what]);
		expect(await lines()).toEqual([
			[null, "couldn't collect a payment"],
			["Di", "made Ed an admin"],
			["Ed", "left the workspace"],
		]);
		await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
		expect((await lines()).slice(1)).toEqual([
			["Di", "made a deleted account an admin"],
			["A deleted account", "left the workspace"],
		]);
	});

	it("pages through every line once, without other workspaces' lines", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Flo");
		const elsewhere = await new Person().signUp("Gus");
		await env.DB.batch(
			Array.from({ length: 119 }, (_, i) => [
				add(workspace, null, "workspace.renamed", { from: `${i}`, to: `${i + 1}` }),
				add(elsewhere, null, "billing.failed"),
			]).flat(),
		);
		const seen: number[] = [];
		const sizes: number[] = [];
		let query = "";
		for (;;) {
			const { data } = await read(owner, workspace, query);
			seen.push(...data.activity.map((line) => line.id));
			sizes.push(data.activity.length);
			if (data.next === null) break;
			query = `?before=${data.next}`;
		}
		expect(sizes).toEqual([50, 50, 20]);
		expect(seen).toEqual([...new Set(seen)].sort((x, y) => y - x));
		expect((await read(owner, workspace, "?before=x")).status).toBe(400);
	});

	it("reads only one page's rows of 100,000, for a workspace and for a person", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Hal");
		const userId = await idOf(owner);
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
			 INSERT INTO activity (workspace_id, user_id, action, details, created_at)
			 SELECT ?, ?, 'member.left', '{}', i FROM n`,
		)
			.bind(workspace, userId)
			.run();
		let rowsRead = 0;
		const db = {
			prepare: (sql: string) => ({
				bind: (...values: unknown[]) => ({
					all: async () => {
						const result = await env.DB.prepare(sql)
							.bind(...values)
							.all();
						rowsRead = result.meta.rows_read;
						return result;
					},
				}),
			}),
		} as unknown as D1Database;
		for (const of of [{ workspaceId: workspace }, { userId }]) {
			expect((await readActivity(db, of, "50000")).activity).toHaveLength(50);
			expect(rowsRead).toBeGreaterThan(50);
			expect(rowsRead).toBeLessThan(400);
		}
	});
});
