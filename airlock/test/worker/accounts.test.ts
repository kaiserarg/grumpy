import { describe, expect, it } from "vitest";
import type { Me, Member } from "../../src/shared/schemas";
import { Person } from "./client";

describe("accounts", () => {
	it("signs up, signs out and signs back in", async () => {
		const ann = new Person();
		await ann.signUp("Ann", { email: "ann@example.com", workspace: "Ann Co" });
		const me = await ann.call<Me>("GET", "/auth/me");
		expect(me.data.user.name).toBe("Ann");
		expect(me.data.workspaces).toMatchObject([{ name: "Ann Co", role: "owner" }]);

		const oldCookie = ann.cookie;
		await ann.call("POST", "/auth/logout");
		ann.cookie = oldCookie;
		expect((await ann.call("GET", "/auth/me")).status).toBe(401);

		const wrong = { email: "ann@example.com", password: "not the password" };
		expect((await ann.call("POST", "/auth/login", wrong)).status).toBe(401);
		const right = { email: " ANN@example.com", password: "correct horse battery" };
		expect((await ann.call("POST", "/auth/login", right)).status).toBe(200);
		expect((await ann.call("GET", "/auth/me")).status).toBe(200);
	});

	it("refuses a second account with the same email, and short passwords", async () => {
		const input = { name: "Bo", email: "bo@example.com", password: "correct horse battery" };
		expect((await new Person().call("POST", "/auth/signup", input)).status).toBe(201);
		expect((await new Person().call("POST", "/auth/signup", input)).status).toBe(409);
		const short = { ...input, email: "bo2@example.com", password: "short" };
		expect((await new Person().call("POST", "/auth/signup", short)).status).toBe(400);
	});

	it("gives one account when an email signs up twice at once", async () => {
		const input = { name: "Di", email: "di@example.com", password: "correct horse battery" };
		const tries = [1, 2, 3].map(() => new Person().call("POST", "/auth/signup", input));
		const statuses = (await Promise.all(tries)).map((answer) => answer.status);
		expect(statuses.sort()).toEqual([201, 409, 409]);
	});

	it("limits sign-in tries", async () => {
		const guesser = new Person();
		const guess = { email: "nobody@example.com", password: "guess" };
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await guesser.call("POST", "/auth/login", guess)).status);
		}
		expect(statuses.at(-1)).toBe(429);
	});
});

describe("workspaces", () => {
	it("keeps other people out", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Cat");
		const stranger = new Person();
		await stranger.signUp("Dan");
		expect((await stranger.call("GET", `/workspaces/${workspace}/members`)).status).toBe(404);
		expect((await new Person().call("GET", `/workspaces/${workspace}/members`)).status).toBe(401);
	});

	it("lets a person own 20 workspaces, and no more", async () => {
		const owner = new Person();
		await owner.signUp("Hugo");
		for (let i = 2; i <= 20; i++) {
			expect((await owner.call("POST", "/workspaces", { name: `No ${i}` })).status).toBe(201);
		}
		expect((await owner.call("POST", "/workspaces", { name: "No 21" })).status).toBe(409);
		expect((await owner.call<Me>("GET", "/auth/me")).data.workspaces).toHaveLength(20);
	});

	it("invites new and existing people, with the role's limits", async () => {
		const owner = new Person();
		const workspace = await owner.signUp("Eve");
		const path = `/workspaces/${workspace}`;
		const { data } = await owner.call<{ token: string }>("POST", `${path}/invites`, {
			role: "member",
			singleUse: false,
		});

		const newcomer = new Person();
		expect(await newcomer.signUp("Fay", { invite: data.token })).toBe(workspace);
		const existing = new Person();
		await existing.signUp("Gil");
		expect((await existing.call("POST", `/join/${data.token}`)).status).toBe(200);

		const list = await existing.call<{ members: Member[] }>("GET", `${path}/members`);
		expect(list.data.members.map((m) => m.name).sort()).toEqual(["Eve", "Fay", "Gil"]);
		expect((await existing.call("POST", `${path}/invites`, { role: "admin" })).status).toBe(403);

		const ownerId = list.data.members.find((m) => m.role === "owner")?.id;
		const fayId = list.data.members.find((m) => m.name === "Fay")?.id;
		expect((await existing.call("DELETE", `${path}/members/${fayId}`)).status).toBe(403);
		expect((await owner.call("DELETE", `${path}/members/${ownerId}`)).status).toBe(400);
		expect((await owner.call("DELETE", `${path}/members/${fayId}`)).status).toBe(200);
		expect((await newcomer.call("GET", `${path}/members`)).status).toBe(404);
	});
});
