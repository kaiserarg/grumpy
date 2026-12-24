import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { deviceName, type Session } from "../../src/shared/account";
import type { ActivityPage } from "../../src/shared/activity";
import type { Me } from "../../src/shared/schemas";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
const uniqueEmail = () => `${crypto.randomUUID()}@example.com`;

/** The same person on another device. */
async function secondDevice(email: string, password = PASSWORD) {
	const device = new Person();
	const { status } = await device.call("POST", "/auth/login", { email, password });
	return { device, status };
}
const me = async (person: Person) => (await person.call<Me>("GET", "/auth/me")).data;
const sessionsOf = async (person: Person) =>
	(await person.call<{ sessions: Session[] }>("GET", "/account/sessions")).data.sessions;

describe("account", () => {
	it("needs a signed-in person", async () => {
		const nobody = new Person();
		expect((await nobody.call("PATCH", "/account", { name: "X" })).status).toBe(401);
		expect((await nobody.call("GET", "/account/sessions")).status).toBe(401);
		expect((await nobody.call("DELETE", "/account", { password: PASSWORD })).status).toBe(401);
	});

	it("changes the name", async () => {
		const ann = new Person();
		await ann.signUp("Ann");
		expect((await ann.call("PATCH", "/account", { name: " " })).status).toBe(400);
		expect((await ann.call("PATCH", "/account", { name: "Anna" })).status).toBe(200);
		expect((await me(ann)).user.name).toBe("Anna");
	});

	it("changes the email with the password, to one that is free", async () => {
		const taken = uniqueEmail();
		await new Person().signUp("Bo", { email: taken });
		const ann = new Person();
		const old = uniqueEmail();
		await ann.signUp("Ann", { email: old });
		const change = (email: string, password = PASSWORD) =>
			ann.call("PUT", "/account/email", { email, password });

		expect((await change(uniqueEmail(), "wrong password")).status).toBe(403);
		expect((await change(taken.toUpperCase())).status).toBe(409);
		expect((await me(ann)).user.email).toBe(old);

		const next = uniqueEmail();
		expect((await change(next)).status).toBe(200);
		expect((await secondDevice(next)).status).toBe(200);
		expect((await secondDevice(old)).status).toBe(401);
	});

	it("changes the password and signs out other devices", async () => {
		const email = uniqueEmail();
		const ann = new Person();
		await ann.signUp("Ann", { email });
		const { device } = await secondDevice(email);
		const change = (current: string, password: string) =>
			ann.call("PUT", "/account/password", { current, password });

		expect((await change("wrong password", "a new password")).status).toBe(403);
		expect((await change(PASSWORD, "short")).status).toBe(400);
		expect((await device.call("GET", "/auth/me")).status).toBe(200);

		expect((await change(PASSWORD, "a new password")).status).toBe(200);
		expect((await ann.call("GET", "/auth/me")).status).toBe(200);
		expect((await device.call("GET", "/auth/me")).status).toBe(401);
		expect((await secondDevice(email)).status).toBe(401);
		expect((await secondDevice(email, "a new password")).status).toBe(200);
	});

	it("limits password tries from an open session", async () => {
		const ann = new Person();
		await ann.signUp("Ann");
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await ann.call("DELETE", "/account", { password: "guess" })).status);
		}
		expect(statuses.at(-1)).toBe(429);
	});
});

describe("sessions", () => {
	it("lists devices and signs out one, or all others", async () => {
		const email = uniqueEmail();
		const ann = new Person();
		await ann.signUp("Ann", { email });
		const { device: phone } = await secondDevice(email);
		const { device: laptop } = await secondDevice(email);

		const list = await sessionsOf(phone);
		expect(list).toHaveLength(3);
		expect(list.map((s) => s.current)).toEqual([true, false, false]);

		expect((await ann.call("DELETE", `/account/sessions/${list[0]?.id}`)).status).toBe(200);
		expect((await phone.call("GET", "/auth/me")).status).toBe(401);
		expect((await ann.call("DELETE", "/account/sessions")).status).toBe(200);
		expect((await laptop.call("GET", "/auth/me")).status).toBe(401);
		expect(await sessionsOf(ann)).toHaveLength(1);
	});

	it("can't touch another person's sessions", async () => {
		const ann = new Person();
		await ann.signUp("Ann");
		const bo = new Person();
		await bo.signUp("Bo");
		const [session] = await sessionsOf(ann);
		expect((await bo.call("DELETE", `/account/sessions/${session?.id}`)).status).toBe(404);
		await bo.call("DELETE", "/account/sessions");
		expect((await ann.call("GET", "/auth/me")).status).toBe(200);
	});

	it("updates when a device was last seen, at most hourly", async () => {
		const ann = new Person();
		await ann.signUp("Ann");
		const [session] = await sessionsOf(ann);
		const seenAt = async (time: number) => {
			await env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?")
				.bind(time, session?.id)
				.run();
			return (await sessionsOf(ann))[0]?.lastSeenAt;
		};
		const recent = Date.now() - 60_000;
		expect(await seenAt(recent)).toBe(recent);
		const old = Date.now() - 2 * 60 * 60 * 1000;
		expect(await seenAt(old)).toBeGreaterThan(recent);
	});

	it.each([
		[
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
			"Edge on Windows",
		],
		[
			"Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
			"Safari on iPhone",
		],
		[
			"Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
			"Chrome on Android",
		],
		["", "Unknown device"],
	])("names the device %s", (userAgent, name) => {
		expect(deviceName(userAgent)).toBe(name);
	});
});

describe("deleting the account", () => {
	const remove = (person: Person, password = PASSWORD) =>
		person.call<{ error?: string }>("DELETE", "/account", { password });
	const invite = async (owner: Person, workspace: string) =>
		(
			await owner.call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, {
				role: "member",
			})
		).data.token;
	const exists = async (table: "users" | "workspaces", id: string) =>
		(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).bind(id).first()) !== null;

	it("needs the password, then removes the person and the workspaces they are alone in", async () => {
		const email = uniqueEmail();
		const ann = new Person();
		const workspace = await ann.signUp("Ann", { email });
		const { id } = (await me(ann)).user;
		expect((await remove(ann, "wrong password")).status).toBe(403);
		expect(await exists("users", id)).toBe(true);

		const { device } = await secondDevice(email);
		expect((await remove(ann)).status).toBe(200);
		expect(await exists("users", id)).toBe(false);
		expect(await exists("workspaces", workspace)).toBe(false);
		expect((await device.call("GET", "/auth/me")).status).toBe(401);
		expect((await secondDevice(email)).status).toBe(401);
	});

	it("refuses, and deletes nothing, while others depend on the only owner", async () => {
		const owner = new Person();
		const shared = await owner.signUp("Owner", { workspace: "Shared Co" });
		const { data } = await owner.call<{ id: string }>("POST", "/workspaces", { name: "Alone Co" });
		const guest = new Person();
		await guest.signUp("Guest", { invite: await invite(owner, shared) });

		const refused = await remove(owner);
		expect(refused.status).toBe(409);
		expect(refused.data.error).toContain("Shared Co");
		expect(refused.data.error).not.toContain("Alone Co");
		expect(await exists("workspaces", data.id)).toBe(true);
		expect((await me(owner)).workspaces).toHaveLength(2);

		// The guest is free to go. The workspace stays, and its log says that they left.
		expect((await remove(guest)).status).toBe(200);
		expect(await exists("workspaces", shared)).toBe(true);
		const log = await owner.call<ActivityPage>("GET", `/workspaces/${shared}/activity`);
		expect(log.data.activity[0]).toMatchObject({
			who: "A deleted account",
			what: "left the workspace",
		});
		expect((await remove(owner)).status).toBe(200);
		expect(await exists("workspaces", shared)).toBe(false);
	});

	it("lets one of two owners go", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Owner");
		const other = new Person();
		await other.signUp("Other", { invite: await invite(owner, workspace) });
		await env.DB.prepare("UPDATE members SET role = 'owner' WHERE workspace_id = ?")
			.bind(workspace)
			.run();
		expect((await remove(owner)).status).toBe(200);
		expect((await me(other)).workspaces).toMatchObject([{ id: workspace, role: "owner" }]);
	});
});
