import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AgentToken } from "../../src/gate/records";
import { hashToken } from "../../src/worker/crypto";
import { Person } from "./client";

async function setUp() {
	const owner = new Person();
	const workspace = await owner.signUp("Owner");
	const server = crypto.randomUUID();
	await env.DB.prepare(
		"INSERT INTO servers (id, workspace_id, name, created_at) VALUES (?, ?, 'web', 0)",
	)
		.bind(server, workspace)
		.run();
	return { owner, workspace, server, path: `/workspaces/${workspace}/gate/agents` };
}
const make = (person: Person, path: string, input: object) =>
	person.call<{ agent: AgentToken; token: string }>("POST", path, input);

async function join(owner: Person, workspace: string, role: "member" | "admin") {
	const person = new Person();
	await person.signUp(role);
	const { data } = await owner.call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, {
		role,
	});
	expect((await person.call("POST", `/join/${data.token}`, {})).status).toBeLessThan(300);
	const me = await person.call<{ user: { id: string } }>("GET", "/auth/me");
	return { person, id: me.data.user.id };
}

describe("agents' tokens", () => {
	it("are shown once, and only their hash is kept", async () => {
		const { owner, path, server } = await setUp();
		const { status, data } = await make(owner, path, { name: "Claude", serverIds: [server] });
		expect(status).toBe(201);
		expect(data.token).toMatch(/^alk_[0-9a-f]{64}$/);
		expect(data.agent.id).toBe(await hashToken(data.token));
		const list = await owner.call<{ agents: AgentToken[] }>("GET", path);
		expect(list.data.agents).toEqual([data.agent]);
		expect(JSON.stringify(list.data)).not.toContain(data.token);
		const stored = await env.DB.prepare("SELECT * FROM agent_tokens").all();
		expect(JSON.stringify(stored.results)).not.toContain(data.token);
	});

	it("can't be made for another workspace's server, or for none", async () => {
		const { owner, path } = await setUp();
		const other = await setUp();
		expect((await make(owner, path, { name: "A", serverIds: [other.server] })).status).toBe(404);
		expect((await make(owner, path, { name: "A", serverIds: [] })).status).toBe(400);
		expect((await make(owner, path, { name: "", serverIds: null })).status).toBe(400);
		expect((await make(owner, path, { name: "A" })).status).toBe(400);
	});

	it("are made and revoked by admins only, and hidden from strangers", async () => {
		const { owner, path, workspace } = await setUp();
		const { data } = await make(owner, path, { name: "Claude", serverIds: null });
		const { person: member } = await join(owner, workspace, "member");
		const { person: admin } = await join(owner, workspace, "admin");
		const { owner: stranger, path: theirs } = await setUp();
		const one = `${path}/${data.agent.id}`;

		expect((await member.call("GET", path)).status).toBe(200);
		expect((await make(member, path, { name: "B", serverIds: null })).status).toBe(403);
		expect((await member.call("DELETE", one)).status).toBe(403);
		expect((await stranger.call("GET", path)).status).toBe(404);
		expect((await make(stranger, path, { name: "B", serverIds: null })).status).toBe(404);
		expect((await stranger.call("DELETE", one)).status).toBe(404);
		expect((await stranger.call("DELETE", `${theirs}/${data.agent.id}`)).status).toBe(404);

		expect((await admin.call("DELETE", one)).status).toBe(200);
		expect((await admin.call("DELETE", one)).status).toBe(404);
		expect((await owner.call<{ agents: [] }>("GET", path)).data.agents).toEqual([]);
	});

	it("go when their maker leaves or is no longer an admin", async () => {
		const { owner, path, workspace } = await setUp();
		const names = async () =>
			(await owner.call<{ agents: AgentToken[] }>("GET", path)).data.agents.map((a) => a.name);
		await make(owner, path, { name: "Stays", serverIds: null });
		const demoted = await join(owner, workspace, "admin");
		const removed = await join(owner, workspace, "admin");
		await make(demoted.person, path, { name: "Demoted", serverIds: null });
		await make(removed.person, path, { name: "Removed", serverIds: null });
		expect((await names()).sort()).toEqual(["Demoted", "Removed", "Stays"]);

		const members = `/workspaces/${workspace}/members`;
		await owner.call("PATCH", `${members}/${demoted.id}`, { role: "member" });
		await owner.call("DELETE", `${members}/${removed.id}`);
		expect(await names()).toEqual(["Stays"]);
	});

	it("are at most 50 in a workspace", async () => {
		const { owner, path, workspace } = await setUp();
		const { data } = await owner.call<{ user: { id: string } }>("GET", "/auth/me");
		const add = env.DB.prepare(
			"INSERT INTO agent_tokens (id, workspace_id, name, created_by, created_at) VALUES (?, ?, 'A', ?, 0)",
		);
		await env.DB.batch(
			Array.from({ length: 50 }, () => add.bind(crypto.randomUUID(), workspace, data.user.id)),
		);
		expect((await make(owner, path, { name: "One more", serverIds: null })).status).toBe(409);
	});
});
