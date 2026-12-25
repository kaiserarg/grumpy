import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { hashOf } from "../../src/gate/sign";
import { Person } from "./client";
import { DONE, FakeConnector, text } from "./fake-connector";

async function setUp() {
	const owner = new Person();
	const workspace = await owner.signUp("Owner");
	const connector = await FakeConnector.enroll(workspace, "web");
	const agent = async (name: string) => {
		const path = `/workspaces/${workspace}/gate/agents`;
		const { data } = await owner.call<{ token: string; agent: { id: string } }>("POST", path, {
			name,
			serverIds: null,
		});
		const call = async (tool: string, args: object) => {
			const response = await exports.default!.fetch("https://app.test/mcp", {
				method: "POST",
				headers: { authorization: `Bearer ${data.token}`, "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: tool, arguments: args },
				}),
			});
			const reply = (await response.json()) as { result?: { content: { text: string }[] } };
			return { status: response.status, text: reply.result?.content[0]?.text ?? "" };
		};
		return { call, revoke: () => owner.call("DELETE", `${path}/${data.agent.id}`) };
	};
	return { owner, workspace, connector, agent };
}
const write = { server: "web", path: "/srv/app/a.txt", content: "NEW" };

it("hands an agent what the server answered, once", async () => {
	const { connector, agent } = await setUp();
	await connector.connect();
	const { call } = await agent("Claude");
	expect((await call("list_servers", {})).text).toContain('"state": "online"');
	const reading = call("file_read", { server: "web", path: "/var/log/app.log" });
	const asked = await connector.next("ask");
	expect(asked).toMatchObject({ askedBy: "Claude", operation: { kind: "file.read" } });
	const id = asked?.operationId ?? "";
	await connector.answer(id, text("a line of the log"));
	expect((await reading).text).toContain("a line of the log");
	const again = await call("check_operation", { operation: id });
	expect(again.text).toContain("already handed over");
});

it("gives an id while a change waits, and only this agent sees how it ends", async () => {
	const { connector, agent, workspace } = await setUp();
	await connector.connect();
	const [claude, other] = [await agent("Claude"), await agent("Other")];
	const writing = claude.call("file_write", write);
	const asked = await connector.next("ask");
	const id = asked?.operationId ?? "";
	const plan = connector.plan(id, { kind: "file.write", path: write.path, content: "NEW" });
	await connector.answer(id, { state: "waiting", plan, planHash: await hashOf(plan) });
	const waiting = (await writing).text;
	expect(waiting).toContain(`https://app.test/w/${workspace}/approvals/${id}`);
	expect(waiting).not.toContain("NEW-LINE");
	expect((await other.call("check_operation", { operation: id })).text).toContain("no such");

	const checking = claude.call("check_operation", { operation: id });
	await connector.answer(id, DONE);
	expect((await checking).text).toContain("The change was made");
});

it("ends what a revoked agent still has open", async () => {
	const { connector, agent } = await setUp();
	await connector.connect();
	const { call, revoke } = await agent("Claude");
	const writing = call("file_write", write);
	const id = (await connector.next("ask"))?.operationId ?? "";
	expect((await revoke()).status).toBe(200);
	expect((await connector.next("denied"))?.operationId).toBe(id);
	expect((await writing).text).toContain("said no");
	expect((await call("list_servers", {})).status).toBe(401);
});

it("can't ask a server that is over the plan's limit, not even to look", async () => {
	const { workspace, connector, agent } = await setUp();
	await env.DB.prepare("UPDATE servers SET created_at = 0 WHERE id = ?")
		.bind(connector.server.id)
		.run();
	const second = await FakeConnector.enroll(workspace, "second");
	await connector.connect();
	await second.connect();
	const { call } = await agent("Claude");
	const looking = { server: "second", path: "/var/log/app.log" };
	expect((await call("file_read", looking)).text).toContain("more servers than its plan allows");
	expect((await call("list_servers", {})).text).toContain("over the plan's limit");
	expect(await second.next("ask", 200)).toBeNull();
	// The first one goes on as before, and with a bigger plan so does the second.
	await env.DB.prepare(
		"INSERT INTO subscriptions VALUES (?1, ?1, 'solo', 'month', 'active', 0, 0, 0, 0)",
	)
		.bind(workspace)
		.run();
	const reading = call("file_read", looking);
	await second.answer((await second.next("ask"))?.operationId ?? "", text("a line"));
	expect((await reading).text).toContain("a line");
});

it("ends what an agent still has open when its maker is demoted, removed, or deletes their account", async () => {
	const { owner, workspace, connector } = await setUp();
	await connector.connect();
	const members = `/workspaces/${workspace}/members`;
	const ways: ((admin: Person, id: string) => Promise<{ status: number }>)[] = [
		(_, id) => owner.call("PATCH", `${members}/${id}`, { role: "member" }),
		(_, id) => owner.call("DELETE", `${members}/${id}`),
		(admin) => admin.call("DELETE", "/account", { password: "correct horse battery" }),
	];
	for (const way of ways) {
		const invites = `/workspaces/${workspace}/invites`;
		const { data: invite } = await owner.call("POST", invites, { role: "admin" });
		const admin = new Person();
		await admin.signUp("Admin");
		await admin.call("POST", `/join/${invite.token}`, {});
		const me = await admin.call<{ user: { id: string } }>("GET", "/auth/me");
		const made = await admin.call<{ agent: { id: string } }>(
			"POST",
			`/workspaces/${workspace}/gate/agents`,
			{ name: "Theirs", serverIds: null },
		);
		const operation = { kind: "file.write", path: write.path, content: "NEW" } as const;
		const { id } = await connector.ask(operation, { id: made.data.agent.id, name: "Theirs" });
		await connector.next("ask");
		expect((await way(admin, me.data.user.id)).status).toBe(200);
		expect((await connector.next("denied"))?.operationId).toBe(id);
	}
});
