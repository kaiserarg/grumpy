import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { Keys } from "../../src/gate/envelope";
import type { Approval, Plan } from "../../src/gate/messages";
import type { Device, OperationRecord } from "../../src/gate/records";
import { hashOf, type Signed } from "../../src/gate/sign";
import type { Me } from "../../src/shared/schemas";
import { Person } from "./client";
import { DONE, FakeConnector, newKeys, WRITE } from "./fake-connector";

type Answer = { operation: OperationRecord; error?: string };
let owner: Person;
let member: Person;
let workspace: string;
let phone: Keys;
let membersPhone: Keys;
let connector: FakeConnector;
const at = (id: string, action = "") =>
	`/workspaces/${workspace}/gate/operations/${id}${action && `/${action}`}`;
const stateOf = async (id: string) =>
	(await owner.call<Answer>("GET", at(id))).data.operation.state;
const approve = (person: Person, id: string, approval: unknown) =>
	person.call<Answer>("POST", at(id, "approve"), { approval });
async function pairPhone(person: Person) {
	const keys = await newKeys();
	const { data } = await person.call<{ device: Device }>(
		"POST",
		`/workspaces/${workspace}/gate/devices`,
		{ name: "Phone", publicKey: keys.publicKey },
	);
	return { keys, device: data.device };
}

beforeAll(async () => {
	[owner, member] = [new Person(), new Person()];
	workspace = await owner.signUp("Olga");
	await member.signUp("Mia");
	const { data } = await member.call<Me>("GET", "/auth/me");
	await env.DB.prepare(
		"INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'member', 1)",
	)
		.bind(workspace, data.user.id)
		.run();
	phone = (await pairPhone(owner)).keys;
	membersPhone = (await pairPhone(member)).keys;
	connector = await FakeConnector.enroll(workspace);
	await connector.connect();
});

describe("approving", () => {
	it("passes a member's signed approval to the server, once", async () => {
		const proposed = await connector.propose();
		const approval = await connector.approval(proposed, membersPhone);
		const { status, data } = await approve(member, proposed.id, approval);
		expect(status).toBe(200);
		expect(data.operation).toMatchObject({ state: "approved", decidedBy: "Mia" });
		expect((await connector.next("approved"))?.approval).toEqual(approval);

		expect((await approve(member, proposed.id, approval)).status).toBe(409);
		const another = await connector.approval(proposed, phone);
		expect((await approve(owner, proposed.id, another)).status).toBe(409);
		expect(await connector.next("approved", 300)).toBeNull();
	});

	it("goes to the server only once when it is sent many times together", async () => {
		const proposed = await connector.propose();
		const approval = await connector.approval(proposed, phone);
		const answers = await Promise.all(
			Array.from({ length: 5 }, () => approve(owner, proposed.id, approval)),
		);
		expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
		expect(await connector.next("approved")).not.toBeNull();
		expect(await connector.next("approved", 300)).toBeNull();
	});

	it("refuses an approval of other content, another operation or another server", async () => {
		const proposed = await connector.propose();
		const other = await connector.propose();
		// What the person read had other content, so its hash differs.
		const changed: Plan = { ...proposed.plan, summary: "Something harmless" };
		const wrong: Partial<Approval>[] = [
			{ planHash: await hashOf(changed) },
			{ operationId: other.id },
			{ serverId: "another-server" },
		];
		for (const change of wrong) {
			const approval = await connector.approval(proposed, phone, change);
			expect([change, (await approve(owner, proposed.id, approval)).status]).toEqual([change, 409]);
		}
		expect(await stateOf(proposed.id)).toBe("waiting");
		expect(await stateOf(other.id)).toBe("waiting");
	});

	it("refuses one that is over five minutes old, lasts longer, or is from the future", async () => {
		const proposed = await connector.propose();
		const now = Date.now();
		const minutes = (count: number) => count * 60_000;
		for (const [issuedAt, expiresAt] of [
			[now - minutes(5) - 1000, now - 1000],
			[now, now + minutes(5) + 1],
			[now + minutes(2), now + minutes(3)],
			[now, now - 1],
		] as const) {
			const approval = await connector.approval(proposed, phone, { issuedAt, expiresAt });
			expect((await approve(owner, proposed.id, approval)).status).toBe(409);
		}
		expect(await stateOf(proposed.id)).toBe("waiting");
	});

	it("refuses forged signatures, fields nobody signed, and no approval at all", async () => {
		const proposed = await connector.propose();
		const real = await connector.approval(proposed, phone);
		// Someone else's key, under the name of the real one.
		const forged = { ...(await connector.approval(proposed, await newKeys())), key: real.key };
		expect((await approve(owner, proposed.id, forged)).status).toBe(409);
		const altered: Signed<Approval> = { ...real, body: { ...real.body, nonce: "0".repeat(32) } };
		expect((await approve(owner, proposed.id, altered)).status).toBe(409);
		const extra = { ...real, body: { ...real.body, note: "x" } };
		for (const bad of [extra, undefined, null, {}, "yes", { ...real, signature: 1 }]) {
			expect([bad, (await approve(owner, proposed.id, bad)).status]).toEqual([bad, 400]);
		}
		expect(await stateOf(proposed.id)).toBe("waiting");
	});

	it("needs a device of the person's own, that is still paired", async () => {
		const proposed = await connector.propose();
		const membersApproval = await connector.approval(proposed, membersPhone);
		expect((await approve(owner, proposed.id, membersApproval)).status).toBe(403);
		const unknown = await connector.approval(proposed, await newKeys());
		expect((await approve(owner, proposed.id, unknown)).status).toBe(403);

		const { keys, device } = await pairPhone(owner);
		await owner.call("DELETE", `/workspaces/${workspace}/gate/devices/${device.id}`);
		const removed = await connector.approval(proposed, keys);
		expect((await approve(owner, proposed.id, removed)).status).toBe(403);
		expect(await stateOf(proposed.id)).toBe("waiting");
	});

	it("leaves a critical one to the server's own command", async () => {
		const decision = { outcome: "approve", critical: true, reason: "Rule", ruleId: "r" } as const;
		const proposed = await connector.propose(WRITE, { decision });
		const approval = await connector.approval(proposed, phone);
		const { status, data } = await approve(owner, proposed.id, approval);
		expect(status).toBe(409);
		expect(data.error).toContain(`airlock approve ${proposed.id}`);
		expect(await stateOf(proposed.id)).toBe("waiting");
	});

	it("keeps it waiting when the server doesn't trust the device yet, with the command", async () => {
		const about = (devices: string[]) =>
			env.DB.prepare("UPDATE servers SET about = ? WHERE id = ?")
				.bind(JSON.stringify({ devices }), connector.server.id)
				.run();
		const proposed = await connector.propose();
		const approval = await connector.approval(proposed, phone);
		await about(["another"]);
		const { status, data } = await approve(owner, proposed.id, approval);
		expect(status).toBe(409);
		expect(data.error).toContain(`airlock devices accept ${phone.publicKey}`);
		expect(await stateOf(proposed.id)).toBe("waiting");
		await about([approval.key]);
		expect((await approve(owner, proposed.id, approval)).status).toBe(200);
		await connector.next("approved");
	});

	it("follows rules that became stricter while it waited, for an undo as for the change", async () => {
		const setRules = (rule: object) =>
			env.DB.prepare("UPDATE servers SET policy = ? WHERE id = ?")
				.bind(JSON.stringify({ version: 1, rules: [rule] }), connector.server.id)
				.run();
		const rule = { id: "r", kinds: [], paths: ["/srv/**"], critical: false };
		const change = await connector.propose();
		await approve(owner, change.id, await connector.approval(change, phone));
		await connector.next("approved");
		await connector.answer(change.id, DONE);
		const { data } = await owner.call<Answer>("POST", at(change.id, "undo"));
		const undo = { kind: "undo", operationId: change.id } as const;
		await connector.next("ask");
		const plan = connector.plan(data.operation.id, undo);
		const planHash = await hashOf(plan);
		await connector.answer(plan.operationId, { state: "waiting", plan, planHash });

		const waiting = [await connector.propose(), { id: plan.operationId, planHash }];
		for (const one of waiting) {
			const approval = await connector.approval(one, phone);
			await setRules({ ...rule, outcome: "never" });
			expect((await approve(owner, one.id, approval)).status).toBe(409);
			await setRules({ ...rule, outcome: "approve", critical: true });
			const critical = await approve(owner, one.id, approval);
			expect([critical.status, critical.data.error]).toEqual([
				409,
				expect.stringContaining(`airlock approve ${one.id}`),
			]);
			expect(await stateOf(one.id)).toBe("waiting");
			await setRules({ ...rule, outcome: "approve" });
			expect((await approve(owner, one.id, approval)).status).toBe(200);
			await connector.next("approved");
		}
	});

	it("never happens by opening something", async () => {
		const proposed = await connector.propose();
		await owner.call("GET", at(proposed.id));
		for (const action of ["approve", "deny", "undo"]) {
			expect((await owner.call("GET", at(proposed.id, action))).status).toBe(404);
		}
		expect(await stateOf(proposed.id)).toBe("waiting");
	});
});

describe("denying and undoing", () => {
	it("denies what waits, and nobody can approve it afterwards", async () => {
		const proposed = await connector.propose();
		const { status, data } = await member.call<Answer>("POST", at(proposed.id, "deny"));
		expect([status, data.operation.state, data.operation.decidedBy]).toEqual([
			200,
			"denied",
			"Mia",
		]);
		expect((await connector.next("denied"))?.operationId).toBe(proposed.id);
		expect((await member.call("POST", at(proposed.id, "deny"))).status).toBe(409);
		const late = await connector.approval(proposed, phone);
		expect((await approve(owner, proposed.id, late)).status).toBe(409);
	});

	it("asks for an undo in the person's name, and only for what can be undone", async () => {
		const proposed = await connector.propose();
		expect((await owner.call("POST", at(proposed.id, "undo"))).status).toBe(409);
		await approve(owner, proposed.id, await connector.approval(proposed, phone));
		await connector.next("approved");
		await connector.answer(proposed.id, DONE);

		const { status, data } = await member.call<Answer>("POST", at(proposed.id, "undo"));
		expect(status).toBe(201);
		expect(data.operation).toMatchObject({ askedBy: "Mia", undoes: proposed.id, state: "sent" });
		const ask = await connector.next("ask");
		expect(ask?.operation).toEqual({ kind: "undo", operationId: proposed.id });
		expect((await owner.call("POST", at(proposed.id, "undo"))).status).toBe(409);
	});

	it("shows a stranger nothing, also under their own workspace", async () => {
		const proposed = await connector.propose();
		const approval = await connector.approval(proposed, phone);
		const stranger = new Person();
		const own = await stranger.signUp("Stranger");
		for (const action of ["approve", "deny", "undo"]) {
			for (const path of [
				at(proposed.id, action),
				`/workspaces/${own}/gate/operations/${proposed.id}/${action}`,
			]) {
				expect((await stranger.call("POST", path, { approval })).status).toBe(404);
			}
		}
		expect(await stateOf(proposed.id)).toBe("waiting");
	});
});
