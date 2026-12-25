import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { askable } from "../../src/worker/gate/ask";
import { gateOf } from "../../src/worker/gate/stub";
import { Person } from "./client";
import { DONE, FakeConnector, newKeys, openLine, WRITE } from "./fake-connector";

async function start() {
	const owner = new Person();
	const workspaceId = await owner.signUp("Owner");
	const connector = await FakeConnector.enroll(workspaceId);
	await connector.connect();
	return { owner, workspaceId, connector, gate: gateOf(workspaceId) };
}

describe("an agent gone wrong", () => {
	it("can't fill the queue so that a person can't undo, or another agent can't ask", async () => {
		const { owner, workspaceId, connector, gate } = await start();
		const { id } = await connector.ask(WRITE);
		await connector.next("ask");
		await connector.answer(id, DONE);
		const known = await askable(env.DB, workspaceId, connector.server.id);
		if (!known) throw new Error("No server");
		const flood = { id: "bad-agent", name: "Bad" };
		for (let i = 0; i < 120; i++) await gate.ask({ ...known, operation: WRITE, asker: flood });
		const undo = await owner.call(
			"POST",
			`/workspaces/${workspaceId}/gate/operations/${id}/undo`,
			{},
		);
		expect(undo.status).toBe(201);
		const other = await gate.ask({
			...known,
			operation: WRITE,
			asker: { id: "good-agent", name: "Good" },
		});
		expect(other.ok).toBe(true);
	});

	it("can't keep a server away by knocking in its name", async () => {
		const { connector } = await start();
		const path = `/api/connector/connect?server=${connector.server.id}`;
		for (let i = 0; i < 10; i++) await openLine(path);
		expect(await connector.connect()).not.toBeNull();
	});
});

describe("rules made stricter while something waits", () => {
	it("hold for what was asked before", async () => {
		const { owner, workspaceId, connector, gate } = await start();
		const { id, planHash } = await connector.propose();
		const never = { id: "stop", outcome: "never", kinds: ["file.*"], critical: false };
		const saved = await owner.call("PUT", `/workspaces/${workspaceId}/gate/policy`, {
			policy: { version: 1, rules: [never] },
		});
		expect(saved.status).toBe(200);
		const phone = await newKeys();
		const paired = await owner.call("POST", `/workspaces/${workspaceId}/gate/devices`, {
			name: "Phone",
			publicKey: phone.publicKey,
		});
		expect(paired.status).toBe(201);
		const approval = await connector.approval({ id, planHash }, phone);
		const path = `/workspaces/${workspaceId}/gate/operations/${id}/approve`;
		expect((await owner.call("POST", path, { approval })).status).toBe(409);
		expect((await gate.get(id))?.state).not.toBe("approved");
	});
});
