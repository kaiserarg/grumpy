import { exports } from "cloudflare:workers";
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
