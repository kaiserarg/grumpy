import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { EnrollResponse } from "../../src/gate/messages";
import type { Server } from "../../src/gate/records";
import { exportPublic, newKeyPair } from "../../src/gate/sign";
import type { ActivityPage } from "../../src/shared/activity";
import { Person } from "./client";

type Added = { server: Server; code: string; expiresAt: number };

const newKey = async () => exportPublic((await newKeyPair(true)).publicKey);
async function start() {
	const owner = new Person();
	const workspace = await owner.signUp("Ann");
	const path = `/workspaces/${workspace}/gate/servers`;
	const add = async (name = "Shop") => (await owner.call<Added>("POST", path, { name })).data;
	/** Free has room for one server. */
	const pay = () =>
		env.DB.prepare(
			"INSERT INTO subscriptions VALUES (?1, ?1, 'solo', 'month', 'active', 0, 0, 0, 0)",
		)
			.bind(workspace)
			.run();
	const list = async () => (await owner.call<{ servers: Server[] }>("GET", path)).data.servers;
	return { owner, workspace, path, add, pay, list };
}
/** From an address of its own, unless given one. */
const enroll = async (code: string, publicKey?: string, from = new Person()) =>
	from.call<EnrollResponse & { error?: string }>("POST", "/connector/enroll", {
		code,
		publicKey: publicKey ?? (await newKey()),
		hostname: "shop-1",
	});

describe("servers", () => {
	it("connect with a code, once", async () => {
		const { add, list } = await start();
		const { server, code, expiresAt } = await add();
		expect(code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
		expect(Math.round((expiresAt - Date.now()) / 60_000)).toBe(10);
		expect(await list()).toEqual([server]);
		// The code itself is never stored.
		const { results } = await env.DB.prepare("SELECT * FROM enrollments").all();
		expect(JSON.stringify(results)).not.toContain(code);

		const publicKey = await newKey();
		const { status, data } = await enroll(code.toLowerCase().replaceAll("-", " "), publicKey);
		expect(status).toBe(201);
		expect(data).toMatchObject({ serverId: server.id, serverName: "Shop" });
		expect(data.workspaceKey).toHaveLength(87);
		expect((await list())[0]?.enrolledAt).toBeGreaterThan(0);
		const stored = env.DB.prepare("SELECT public_key FROM servers WHERE id = ?").bind(server.id);
		expect(await stored.first("public_key")).toBe(publicKey);

		expect((await enroll(code)).status).toBe(404);
		expect(await stored.first("public_key")).toBe(publicKey);
	});

	it("let only one in when two use a code together", async () => {
		const { add } = await start();
		const { code } = await add();
		const both = await Promise.all([enroll(code), enroll(code)]);
		expect(both.map(({ status }) => status).sort()).toEqual([201, 404]);
	});

	it("stop at the plan's limit, and stay in the list when the plan goes down", async () => {
		const { owner, workspace, path, add, pay, list } = await start();
		const first = await add("First");
		expect(await owner.call("POST", path, { name: "Second" })).toMatchObject({
			status: 409,
			data: { error: "The Free plan allows 1 server. Upgrade or remove one first." },
		});
		await pay();
		const second = await add("Second");
		expect((await list()).map(({ inPlan }) => inPlan)).toEqual([true, true]);
		await env.DB.prepare("DELETE FROM subscriptions WHERE workspace_id = ?").bind(workspace).run();
		const plans = Object.fromEntries((await list()).map(({ id, inPlan }) => [id, inPlan]));
		expect(plans).toEqual({ [first.server.id]: true, [second.server.id]: false });
	});

	it("get every key of a workspace alike, and another workspace's never", async () => {
		const [one, other] = [await start(), await start()];
		await one.pay();
		const keys = [];
		for (const { add } of [one, one, other]) {
			keys.push((await enroll((await add()).code)).data.workspaceKey);
		}
		expect(keys[0]).toBe(keys[1]);
		expect(keys[0]).not.toBe(keys[2]);
	});

	it("can't connect ten minutes and a second later", async () => {
		const { add } = await start();
		const { code, server } = await add();
		const age = (ms: number) =>
			env.DB.prepare("UPDATE enrollments SET expires_at = expires_at - ? WHERE server_id = ?")
				.bind(ms, server.id)
				.run();
		await age(10 * 60_000 + 1000);
		expect((await enroll(code)).status).toBe(404);
		// The same code had worked nine minutes in, so it was the time.
		await age(-60_000 - 1000);
		expect((await enroll(code)).status).toBe(201);
	});

	it("get a new code that ends the old one, until they are connected", async () => {
		const { owner, path, add } = await start();
		const { server, code } = await add();
		const again = () => owner.call<Added>("POST", `${path}/${server.id}/code`);
		const { data } = await again();
		expect((await enroll(code)).status).toBe(404);
		expect((await enroll(data.code)).status).toBe(201);
		expect((await again()).status).toBe(409);
	});

	it("don't use up a code with a bad key, and don't let anyone keep guessing", async () => {
		const { add } = await start();
		const { code } = await add();
		const guesser = new Person();
		expect((await enroll(code, "A".repeat(87), guesser)).status).toBe(400);
		for (let i = 0; i < 9; i++) {
			expect((await enroll("AAAA-AAAA-AAAA", undefined, guesser)).status).toBe(404);
		}
		expect((await enroll(code, undefined, guesser)).status).toBe(429);
		expect((await enroll(code)).status).toBe(201);
	});

	it("can be renamed, given rules of their own, and removed", async () => {
		const { owner, workspace, path, add, list } = await start();
		const { server, code } = await add();
		await enroll(code);
		const change = (body: object) => owner.call("PATCH", `${path}/${server.id}`, body);
		const policy = { version: 1, rules: [{ id: "a", outcome: "never", kinds: ["file.*"] }] };
		expect((await change({ name: "Shop 2", policy })).status).toBe(200);
		expect((await list())[0]).toMatchObject({ name: "Shop 2", policy });
		expect(
			(await change({ policy: { version: 1, rules: [{ id: "a", outcome: "maybe" }] } })).status,
		).toBe(400);
		await change({ name: "Shop 3" });
		expect((await list())[0]).toMatchObject({ name: "Shop 3", policy });
		await change({ policy: null });
		expect((await list())[0]?.policy).toBeNull();
		expect((await owner.call("DELETE", `${path}/${server.id}`)).status).toBe(200);
		expect(await list()).toEqual([]);

		const log = await owner.call<ActivityPage>("GET", `/workspaces/${workspace}/activity`);
		const lines = log.data.activity.map(({ who, what }) => `${who ?? "-"} ${what}`).reverse();
		expect(lines.slice(1)).toEqual([
			"Ann added the server “Shop”",
			"- connected the server “Shop”",
			"Ann renamed the server “Shop” to “Shop 2”",
			"Ann changed the rules for “Shop 2”",
			"Ann renamed the server “Shop 2” to “Shop 3”",
			"Ann made “Shop 3” follow the workspace's rules",
			"Ann removed the server “Shop 3”",
		]);
	});

	it("take their code with them when they are removed", async () => {
		const { owner, path, add } = await start();
		const { server, code } = await add();
		await owner.call("DELETE", `${path}/${server.id}`);
		expect((await enroll(code)).status).toBe(404);
	});

	it("are closed to strangers, and to members for changes", async () => {
		const { owner, workspace, path, add } = await start();
		const { server } = await add();
		const invite = await owner.call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, {
			role: "member",
		});
		const [member, stranger] = [new Person(), new Person()];
		await member.signUp("Bo", { invite: invite.data.token });
		await stranger.signUp("Cy");
		expect((await member.call("GET", path)).status).toBe(200);
		for (const [method, address] of [
			["POST", path],
			["POST", `${path}/${server.id}/code`],
			["PATCH", `${path}/${server.id}`],
			["DELETE", `${path}/${server.id}`],
		] as const) {
			expect((await member.call(method, address, { name: "X" })).status).toBe(403);
			expect((await stranger.call(method, address, { name: "X" })).status).toBe(404);
		}
		expect((await stranger.call("GET", path)).status).toBe(404);
	});
});
