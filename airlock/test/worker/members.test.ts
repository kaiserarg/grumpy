import { describe, expect, it } from "vitest";
import type { ActivityPage } from "../../src/shared/activity";
import type { Invite } from "../../src/shared/members";
import type { Me, Member } from "../../src/shared/schemas";
import { Person } from "./client";

const idOf = async (person: Person) => (await person.call<Me>("GET", "/auth/me")).data.user.id;

async function invite(by: Person, path: string, input: object) {
	const { status, data } = await by.call<{ token: string }>("POST", `${path}/invites`, input);
	expect(status).toBe(201);
	return data.token;
}

/** A workspace with an owner, two admins and two members, and a stranger. */
async function team() {
	const owner = new Person();
	const workspace = await owner.signUp("Owner", { workspace: "Team Co" });
	const path = `/workspaces/${workspace}`;
	const add = async (name: string, role: string) => {
		const person = new Person();
		await person.signUp(name, { invite: await invite(owner, path, { role }) });
		return { person, id: await idOf(person) };
	};
	const stranger = new Person();
	await stranger.signUp("Stranger");
	return {
		path,
		workspace,
		owner: { person: owner, id: await idOf(owner) },
		admin: await add("Admin", "admin"),
		admin2: await add("Admin2", "admin"),
		member: await add("Member", "member"),
		member2: await add("Member2", "member"),
		stranger: { person: stranger, id: await idOf(stranger) },
	};
}
const roles = async (person: Person, path: string) => {
	const { data } = await person.call<{ members: Member[] }>("GET", `${path}/members`);
	return Object.fromEntries(data.members.map((m) => [m.name, m.role]));
};
const invites = async (person: Person, path: string) =>
	(await person.call<{ invites: Invite[] }>("GET", `${path}/invites`)).data.invites;

describe("members", () => {
	it("lets only the owner change roles, hand over and delete", async () => {
		const t = await team();
		const actions: [string, string, object][] = [
			["PATCH", `${t.path}/members/${t.member2.id}`, { role: "admin" }],
			["PATCH", `${t.path}/members/${t.admin2.id}`, { role: "member" }],
			["PATCH", `${t.path}/members/${t.owner.id}`, { role: "member" }],
			["PUT", `${t.path}/owner`, { userId: t.member.id }],
			["DELETE", t.path, { name: "Team Co" }],
		];
		for (const action of actions) {
			expect((await t.admin.person.call(...action)).status).toBe(403);
			expect((await t.member.person.call(...action)).status).toBe(403);
			expect((await t.stranger.person.call(...action)).status).toBe(404);
			expect((await new Person().call(...action)).status).toBe(401);
		}
		expect(await roles(t.owner.person, t.path)).toEqual({
			Owner: "owner",
			Admin: "admin",
			Admin2: "admin",
			Member: "member",
			Member2: "member",
		});
	});

	it("lets the owner change roles, but not to or from owner", async () => {
		const t = await team();
		const change = async (id: string, role: string) =>
			(await t.owner.person.call("PATCH", `${t.path}/members/${id}`, { role })).status;
		expect(await change(t.member.id, "admin")).toBe(200);
		expect(await change(t.admin.id, "member")).toBe(200);
		expect(await change(t.member2.id, "owner")).toBe(400);
		expect(await change(t.owner.id, "admin")).toBe(400);
		expect(await change(t.stranger.id, "admin")).toBe(404);
		expect(await roles(t.owner.person, t.path)).toMatchObject({
			Owner: "owner",
			Member: "admin",
			Admin: "member",
			Member2: "member",
		});
	});

	it("removes people within each role's limits", async () => {
		const t = await team();
		const remove = async (by: Person, id: string) =>
			(await by.call("DELETE", `${t.path}/members/${id}`)).status;
		for (const { id } of [t.owner, t.admin, t.member2]) {
			expect(await remove(t.member.person, id)).toBe(403);
			expect(await remove(t.stranger.person, id)).toBe(404);
		}
		expect(await remove(t.admin.person, t.owner.id)).toBe(403);
		expect(await remove(t.admin.person, t.admin2.id)).toBe(403);
		expect(await remove(t.admin.person, t.stranger.id)).toBe(404);
		expect(await remove(t.admin.person, t.member2.id)).toBe(200);
		expect(await remove(t.owner.person, t.admin2.id)).toBe(200);
		expect(await roles(t.owner.person, t.path)).toEqual({
			Owner: "owner",
			Admin: "admin",
			Member: "member",
		});
	});

	it("lets everyone but the owner leave", async () => {
		const t = await team();
		for (const { person, id } of [t.member, t.admin]) {
			expect((await person.call("DELETE", `${t.path}/members/${id}`)).status).toBe(200);
			expect((await person.call("GET", `${t.path}/members`)).status).toBe(404);
		}
		const owner = await t.owner.person.call("DELETE", `${t.path}/members/${t.owner.id}`);
		expect(owner.status).toBe(400);
	});

	it("hands ownership over, leaving exactly one owner", async () => {
		const t = await team();
		const hand = async (by: Person, userId: string) =>
			(await by.call("PUT", `${t.path}/owner`, { userId })).status;
		expect(await hand(t.owner.person, t.stranger.id)).toBe(404);
		expect(await hand(t.owner.person, t.owner.id)).toBe(400);
		expect((await roles(t.owner.person, t.path)).Owner).toBe("owner");
		expect(await hand(t.owner.person, t.member.id)).toBe(200);
		expect(await hand(t.owner.person, t.admin.id)).toBe(403);
		expect(await roles(t.owner.person, t.path)).toMatchObject({ Owner: "admin", Member: "owner" });
	});

	it("deletes a workspace after its name is given, and nothing else", async () => {
		const t = await team();
		const { data: other } = await t.owner.person.call<{ id: string }>("POST", "/workspaces", {
			name: "Other",
		});
		const remove = async (name?: string) =>
			(await t.owner.person.call("DELETE", t.path, { name })).status;
		expect(await remove("Team")).toBe(400);
		expect(await remove()).toBe(400);
		expect(await remove("Team Co")).toBe(200);
		const { data } = await t.owner.person.call<Me>("GET", "/auth/me");
		expect(data.workspaces.map((w) => w.id)).toEqual([other.id]);
		expect((await t.member.person.call("GET", `${t.path}/members`)).status).toBe(404);
	});
});

describe("invites", () => {
	it("are for admins, and only the owner invites admins", async () => {
		const t = await team();
		const token = await invite(t.owner.person, t.path, { role: "admin", singleUse: false });
		await invite(t.admin.person, t.path, { role: "member" });
		const asAdmin = { role: "admin" };
		expect((await t.admin.person.call("POST", `${t.path}/invites`, asAdmin)).status).toBe(403);
		const list = await invites(t.admin.person, t.path);
		expect(list).toHaveLength(2);
		expect(list).toContainEqual(
			expect.objectContaining({ role: "admin", singleUse: false, createdBy: "Owner" }),
		);
		expect(list).toContainEqual(
			expect.objectContaining({ role: "member", singleUse: true, createdBy: "Admin" }),
		);
		expect(JSON.stringify(list)).not.toContain(token);

		const one = `${t.path}/invites/${list[0]?.id}`;
		for (const [who, status] of [
			[t.member.person, 403],
			[t.stranger.person, 404],
		] as const) {
			expect((await who.call("GET", `${t.path}/invites`)).status).toBe(status);
			expect((await who.call("POST", `${t.path}/invites`, { role: "member" })).status).toBe(status);
			expect((await who.call("DELETE", one)).status).toBe(status);
		}
		// An admin of one workspace can't revoke another's.
		const mine = (await t.stranger.person.call<Me>("GET", "/auth/me")).data.workspaces[0]?.id;
		const across = `/workspaces/${mine}/invites/${list[0]?.id}`;
		expect((await t.stranger.person.call("DELETE", across)).status).toBe(404);
		expect(await invites(t.owner.person, t.path)).toHaveLength(2);
	});

	it("say where they were sent, only to admins", async () => {
		const t = await team();
		const email = "Zed@example.com";
		await invite(t.owner.person, t.path, { role: "member", email });
		await invite(t.owner.person, t.path, { role: "member" });
		const list = await invites(t.admin.person, t.path);
		expect(list.map((i) => i.email).sort()).toEqual([null, "zed@example.com"].sort());
	});

	it("stop working when revoked", async () => {
		const t = await team();
		const token = await invite(t.owner.person, t.path, { role: "member", singleUse: false });
		const [open] = await invites(t.owner.person, t.path);
		const revoke = () => t.admin.person.call("DELETE", `${t.path}/invites/${open?.id}`);
		expect((await revoke()).status).toBe(200);
		expect((await revoke()).status).toBe(404);
		expect((await t.stranger.person.call("POST", `/join/${token}`)).status).toBe(404);
	});

	it("work once, or for many", async () => {
		const t = await team();
		const once = await invite(t.owner.person, t.path, { role: "member" });
		// Someone who is in already doesn't use it up.
		expect((await t.member.person.call("POST", `/join/${once}`)).status).toBe(200);
		expect((await t.stranger.person.call("POST", `/join/${once}`)).status).toBe(200);
		expect((await new Person().call("GET", `/join/${once}`)).status).toBe(404);
		const signup = (token: string) => ({
			name: "Late",
			email: `${crypto.randomUUID()}@example.com`,
			password: "correct horse battery",
			invite: token,
		});
		const late = signup(once);
		expect((await new Person().call("POST", "/auth/signup", late)).status).toBe(400);
		// The refused sign-up left no account behind.
		const again = { ...late, invite: undefined };
		expect((await new Person().call("POST", "/auth/signup", again)).status).toBe(201);

		const many = await invite(t.owner.person, t.path, { role: "admin", singleUse: false });
		for (let i = 0; i < 2; i++) {
			expect((await new Person().call("POST", "/auth/signup", signup(many))).status).toBe(201);
		}
		expect(await invites(t.owner.person, t.path)).toHaveLength(1);
	});

	it("let in one person when two use the same link at once", async () => {
		const t = await team();
		const token = await invite(t.owner.person, t.path, { role: "member" });
		const other = new Person();
		await other.signUp("Other");
		const answers = await Promise.all(
			[t.stranger.person, other].map((person) => person.call("POST", `/join/${token}`)),
		);
		expect(answers.map((a) => a.status).sort()).toEqual([200, 404]);
	});

	it("end when the admin who made them leaves, is removed or loses the role", async () => {
		const t = await team();
		await invite(t.admin.person, t.path, { role: "member" });
		await invite(t.admin2.person, t.path, { role: "member" });
		await invite(t.owner.person, t.path, { role: "member" });
		await t.owner.person.call("PATCH", `${t.path}/members/${t.admin.id}`, { role: "member" });
		expect(await invites(t.owner.person, t.path)).toHaveLength(2);
		await t.admin2.person.call("DELETE", `${t.path}/members/${t.admin2.id}`);
		expect((await invites(t.owner.person, t.path)).map((i) => i.createdBy)).toEqual(["Owner"]);
	});
});

it("records every change in the activity log", async () => {
	const t = await team();
	const act = async (by: Person, method: string, path: string, input?: object) =>
		expect((await by.call(method, `${t.path}${path}`, input)).status).toBeLessThan(300);
	const token = await invite(t.owner.person, t.path, { role: "member" });
	await act(t.owner.person, "PATCH", "/settings", { name: "New Co" });
	await act(t.owner.person, "PATCH", "/settings", { name: "New Co" });
	await t.stranger.person.call("POST", `/join/${token}`);
	await t.member.person.call("POST", `/join/${token}`);
	await act(t.owner.person, "PATCH", `/members/${t.member.id}`, { role: "admin" });
	await act(t.member2.person, "DELETE", `/members/${t.member2.id}`);
	await act(t.owner.person, "DELETE", `/members/${t.admin2.id}`);
	await invite(t.owner.person, t.path, { role: "admin" });
	const [open] = await invites(t.owner.person, t.path);
	await act(t.owner.person, "DELETE", `/invites/${open?.id}`);
	await act(t.owner.person, "PUT", "/owner", { userId: t.admin.id });
	const { data } = await t.owner.person.call<ActivityPage>("GET", `${t.path}/activity`);
	expect(data.activity.slice(0, 9).map((line) => `${line.who} ${line.what}`)).toEqual([
		"Owner made Admin the owner",
		"Owner cancelled an invite to join as an admin",
		"Owner created a link to join as an admin",
		"Owner removed Admin2",
		"Member2 left the workspace",
		"Owner made Member an admin",
		"Stranger joined as a member",
		"Owner renamed the workspace from “Team Co” to “New Co”",
		"Owner created a link to join as a member",
	]);
});
