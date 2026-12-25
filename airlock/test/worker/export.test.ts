import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Me } from "../../src/shared/schemas";
import { LEFT_OUT, PERSON, WORKSPACE } from "../../src/worker/export";
import { gateOf } from "../../src/worker/gate/stub";
import { Person } from "./client";
import { FakeConnector } from "./fake-connector";

type File = Record<string, Record<string, unknown>[]>;
const personFile = (person: Person) => person.call<File>("GET", "/account/export");
const workspaceFile = (person: Person, id: string) =>
	person.call<File>("GET", `/workspaces/${id}/export`);

async function team() {
	const owner = new Person();
	const workspace = await owner.signUp("Ann", { workspace: "Ann Co" });
	const { data } = await owner.call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, {
		role: "admin",
	});
	const admin = new Person();
	await admin.signUp("Bo", { invite: data.token });
	return { owner, admin, workspace };
}

describe("export", () => {
	it("gives a person what is stored about them, and nobody else", async () => {
		const { owner, admin, workspace } = await team();
		const { status, data } = await personFile(admin);
		expect(status).toBe(200);
		expect(data.profile).toMatchObject([{ name: "Bo" }]);
		expect(data.workspaces).toMatchObject([{ workspace_id: workspace, workspace: "Ann Co" }]);
		expect(data.sessions).toHaveLength(1);
		expect(data.activity).toMatchObject([
			{ action: "member.joined", details: { role: "admin" }, workspace_id: workspace },
		]);
		const { user } = (await owner.call<Me>("GET", "/auth/me")).data;
		expect(JSON.stringify(data)).not.toContain(user.id);
		expect(JSON.stringify(data)).not.toContain(user.email);
		expect((await new Person().call("GET", "/account/export")).status).toBe(401);
	});

	it("gives a workspace's data to its owner only", async () => {
		const { owner, admin, workspace } = await team();
		const { status, data } = await workspaceFile(owner, workspace);
		expect(status).toBe(200);
		expect(data.settings).toMatchObject([{ id: workspace, name: "Ann Co" }]);
		expect(data.members?.map((m) => m.name).sort()).toEqual(["Ann", "Bo"]);
		expect(data.activity?.length).toBeGreaterThan(1);
		expect((await workspaceFile(admin, workspace)).status).toBe(403);
		const stranger = new Person();
		await stranger.signUp("Cy");
		expect((await workspaceFile(stranger, workspace)).status).toBe(404);
	});

	it("has every operation of the workspace, without contents", async () => {
		const { owner, workspace } = await team();
		const connector = await FakeConnector.enroll(workspace);
		await connector.connect();
		const change = await connector.propose();
		const ids = [change.id];
		for (let i = 0; i < 210; i++) {
			const asker = { id: `agent-${i}`, name: "Claude" };
			const { id } = await connector.ask({ kind: "host.info" }, asker);
			await gateOf(workspace).deny(id, { id: "x", name: "Ann" });
			ids.push(id);
		}
		const { data } = await workspaceFile(owner, workspace);
		expect(data.operations?.map(({ id }) => id)).toEqual(ids.reverse());
		expect(data.operations?.at(-1)).toMatchObject({ state: "waiting", askedBy: "Claude" });
		expect(JSON.stringify(data)).not.toMatch(/OLD-LINE|NEW-LINE/);
	});

	it("holds no password, token or hash of one", async () => {
		const { owner, workspace } = await team();
		await owner.call("POST", `/workspaces/${workspace}/invites`, { role: "member" });
		const files = [await personFile(owner), await workspaceFile(owner, workspace)];
		expect(files.map((f) => f.status)).toEqual([200, 200]);
		expect(files[0]?.data.invites).toHaveLength(1);
		// Every token and hash here is 32 bytes of hex.
		for (const { data } of files) expect(JSON.stringify(data)).not.toMatch(/[0-9a-f]{64}/);
	});

	it("limits how often", async () => {
		const ann = new Person();
		await ann.signUp("Ann");
		const statuses: number[] = [];
		for (let i = 0; i < 6; i++) statuses.push((await personFile(ann)).status);
		expect(statuses[0]).toBe(200);
		expect(statuses.at(-1)).toBe(429);
	});

	it("pages through 100,000 lines without losing or repeating one", async () => {
		const { owner, workspace } = await team();
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
			 INSERT INTO activity (workspace_id, user_id, action, details, created_at)
			 SELECT ?, NULL, 'test', json_object('i', i), 1 FROM n`,
		)
			.bind(workspace)
			.run();
		const { data } = await workspaceFile(owner, workspace);
		const seen = new Set(
			data.activity
				?.filter((line) => line.action === "test")
				.map((line) => (line.details as { i: number }).i),
		);
		expect(seen.size).toBe(100_000);
		expect(data.activity?.filter((line) => line.action === "test")).toHaveLength(100_000);
	}, 60_000);

	it("covers every table that belongs to a person or a workspace", async () => {
		const covered = new Set([
			...[...PERSON, ...WORKSPACE].map((part) => `${part.table}.${part.owner}`),
			...Object.keys(LEFT_OUT),
		]);
		const { results: tables } = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'",
		).all<{ name: string }>();
		expect(tables.length).toBeGreaterThan(5);
		const missing: string[] = [];
		for (const { name } of tables) {
			const { results: columns } = await env.DB.prepare(`PRAGMA table_info(${name})`).all<{
				name: string;
			}>();
			const { results: links } = await env.DB.prepare(`PRAGMA foreign_key_list(${name})`).all<{
				table: string;
				from: string;
			}>();
			const owners = new Set([
				...columns.map((c) => c.name).filter((c) => /(^|_)(user|workspace)_id$/.test(c)),
				...links.filter((l) => ["users", "workspaces"].includes(l.table)).map((l) => l.from),
			]);
			for (const owner of owners) {
				if (!covered.has(`${name}.${owner}`)) missing.push(`${name}.${owner}`);
			}
		}
		// Add what is missing to PERSON or WORKSPACE in src/worker/export.ts, or to LEFT_OUT with a reason.
		expect(missing).toEqual([]);
	});
});
