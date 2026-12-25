import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { cleanUp, OLD } from "../../src/worker/cleanup";
import { hashToken } from "../../src/worker/crypto";
import { Person } from "./client";

const password = "correct horse battery";
const DAY = 24 * 60 * 60 * 1000;
const fetchApi = (path: string, init: RequestInit = {}) =>
	exports.default!.fetch(`https://app.test/api${path}`, init);

async function account() {
	const person = new Person();
	const email = `${crypto.randomUUID()}@example.com`;
	await person.signUp("Ann", { email });
	return { person, email };
}
const signIn = async (from: Person, email: string, word = password) =>
	(await from.call("POST", "/auth/login", { email, password: word })).status;

describe("requests", () => {
	it("answers with safe headers, also for errors", async () => {
		for (const response of [await fetchApi("/auth/me"), await fetchApi("/nothing")]) {
			expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(response.headers.get("strict-transport-security")).toBeTruthy();
		}
	});

	it("refuses forms posted from other sites, and bodies over 256 kB", async () => {
		const forged = await fetchApi("/auth/logout", {
			method: "POST",
			headers: { origin: "https://evil.test", "content-type": "text/plain" },
			body: "{}",
		});
		expect(forged.status).toBe(403);
		const huge = await fetchApi("/auth/login", {
			method: "POST",
			headers: { origin: "https://app.test", "content-type": "application/json" },
			body: JSON.stringify({ email: "a@example.com", password: "x".repeat(300_000) }),
		});
		expect(huge.status).toBe(413);
	});

	it("limits how fast one person changes things, and leaves reading and others alone", async () => {
		const { person } = await account();
		let writes = 0;
		// The count starts again each clock minute, so 241 surely have 121 in one of them.
		while (writes < 241 && (await person.call("POST", "/workspaces", {})).status !== 429) writes++;
		expect(writes).toBeGreaterThanOrEqual(120);
		expect(writes).toBeLessThan(241);
		expect((await person.call("GET", "/auth/me")).status).toBe(200);
		const { person: other } = await account();
		expect((await other.call("POST", "/workspaces", {})).status).toBe(400);
	});
});

describe("sign-ups", () => {
	it("are limited from one address, but not for invited people", async () => {
		const bot = new Person();
		const workspace = await bot.signUp("Bot");
		const { data } = await bot.call<{ token: string }>("POST", `/workspaces/${workspace}/invites`, {
			role: "member",
		});
		await env.DB.prepare("UPDATE tries SET count = 20 WHERE key = ?")
			.bind(await hashToken(`signup:${bot.ip}`))
			.run();
		const input = () => ({ name: "Bot", email: `${crypto.randomUUID()}@example.com`, password });
		expect((await bot.call("POST", "/auth/signup", input())).status).toBe(429);
		const invited = { ...input(), invite: data.token };
		expect((await bot.call("POST", "/auth/signup", invited)).status).toBe(201);
		expect((await new Person().call("POST", "/auth/signup", input())).status).toBe(201);
	});
});

describe("session cookie", () => {
	it("is host-only, secure and hidden from scripts", async () => {
		const response = await fetchApi("/auth/signup", {
			method: "POST",
			headers: { "content-type": "application/json", "cf-connecting-ip": "10.9.9.9" },
			body: JSON.stringify({ name: "Bo", email: "bo-cookie@example.com", password }),
		});
		const cookie = response.headers.get("set-cookie") ?? "";
		expect(cookie).toMatch(/^__Host-session=/);
		for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
			expect(cookie).toContain(part);
		}
		expect(cookie).not.toContain("Domain");
	});

	it("without the prefix is ignored on https", async () => {
		const { person } = await account();
		person.cookie = person.cookie.replace("__Host-", "");
		expect((await person.call("GET", "/auth/me")).status).toBe(401);
	});
});

describe("session length", () => {
	const DB = env.DB;
	const age = async (person: Person, idle: number) => {
		const { data } = await person.call<{ user: { id: string } }>("GET", "/auth/me");
		await DB.prepare(
			`UPDATE sessions SET last_seen_at = last_seen_at - ?1, expires_at = expires_at - ?1
			 WHERE user_id = ?2`,
		)
			.bind(idle, data.user.id)
			.run();
		return data.user.id;
	};

	it("starts again at 30 days whenever it is used, in the browser too", async () => {
		const { person } = await account();
		const id = await age(person, 29 * DAY);
		const response = await fetchApi("/auth/me", { headers: { cookie: person.cookie } });
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toContain(person.cookie);
		const ends = await DB.prepare("SELECT expires_at FROM sessions WHERE user_id = ?")
			.bind(id)
			.first<number>("expires_at");
		expect(ends).toBeGreaterThan(Date.now() + 29 * DAY);
	});

	it("ends after 30 days without use", async () => {
		const { person } = await account();
		await age(person, 31 * DAY);
		expect((await person.call("GET", "/auth/me")).status).toBe(401);
	});
});

describe("sign-in limits", () => {
	it("stop one address trying one account, and nobody else", async () => {
		const { email } = await account();
		const attacker = new Person();
		for (let i = 0; i < 10; i++) expect(await signIn(attacker, email, "wrong")).toBe(401);
		expect(await signIn(attacker, email, "wrong")).toBe(429);
		expect(await signIn(attacker, email)).toBe(429);
		expect(await signIn(new Person(), email)).toBe(200);
	});

	it("let a shared office sign in, however many they are", async () => {
		const office = new Person();
		const { email } = await account();
		await env.DB.exec("DELETE FROM tries");
		for (let i = 0; i < 12; i++) expect(await signIn(office, email)).toBe(200);
		const key = await env.DB.prepare("SELECT max(count) AS most FROM tries").first();
		expect(key).toEqual({ most: 0 });
	});

	/** Uses up most of a limit without hashing that many passwords. */
	const setCount = (count: number) =>
		env.DB.prepare("UPDATE tries SET count = ? WHERE count > 0").bind(count).run();

	it("stop one address trying many accounts", async () => {
		const attacker = new Person();
		await signIn(attacker, "one@example.com", "wrong");
		await setCount(50);
		expect(await signIn(attacker, "two@example.com", "wrong")).toBe(429);
	});

	it("stop many addresses trying one account", async () => {
		const { email } = await account();
		await signIn(new Person(), email, "wrong");
		await setCount(100);
		expect(await signIn(new Person(), email, "wrong")).toBe(429);
		await env.DB.prepare("UPDATE tries SET expires_at = 0").run();
		expect(await signIn(new Person(), email)).toBe(200);
	});

	it("count a whole IPv6 network as one address", async () => {
		const { email } = await account();
		for (let i = 0; i < 10; i++) {
			const attacker = new Person();
			attacker.ip = i % 2 ? `2001:db8:0:7::${i}` : `2001:0DB8::7:1:2:3:${i}`;
			expect(await signIn(attacker, email, "wrong")).toBe(401);
		}
		const next = new Person();
		next.ip = "2001:db8:0:7:ffff::1";
		expect(await signIn(next, email, "wrong")).toBe(429);
	});
});

describe("limits in a row", () => {
	it("don't let one visitor use up what everyone shares", async () => {
		const flood = new Person();
		const send = (from: Person) =>
			from.call("POST", "/support", { email: "a@example.com", text: "Hello, I need some help" });
		const statuses: number[] = [];
		for (let i = 0; i < 9; i++) statuses.push((await send(flood)).status);
		expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429, 429, 429]);
		const shared = await env.DB.prepare("SELECT count FROM tries WHERE key = ?")
			.bind(await hashToken("support"))
			.first("count");
		expect(shared).toBe(5);
		expect((await send(new Person())).status).toBe(201);
	});

	it("start again when their time is over", async () => {
		const flood = new Person();
		const send = async () =>
			(await flood.call("POST", "/support", { email: "a@example.com", text: "Hello again, all" }))
				.status;
		for (let i = 0; i < 6; i++) await send();
		expect(await send()).toBe(429);
		await env.DB.prepare("UPDATE tries SET expires_at = ? WHERE key = ?")
			.bind(Date.now(), await hashToken(`support:${flood.ip}`))
			.run();
		expect(await send()).toBe(201);
	});
});

describe("clean-up", () => {
	it("knows every table with an expiry", async () => {
		const { results } = await env.DB.prepare(
			`SELECT tables.name FROM sqlite_schema AS tables, pragma_table_info(tables.name) AS columns
			 WHERE tables.type = 'table' AND columns.name = 'expires_at'`,
		).all<{ name: string }>();
		const known = OLD.map(({ table }) => table);
		expect(results.map(({ name }) => name).filter((name) => !known.includes(name))).toEqual([]);
		expect(results.length).toBeGreaterThan(3);
	});

	it("deletes what has expired and keeps the rest", async () => {
		const { person } = await account();
		const { person: gone } = await account();
		const me = await gone.call<{ user: { id: string } }>("GET", "/auth/me");
		await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
			.bind(Date.now() - DAY / 2, me.data.user.id)
			.run();
		const count = () =>
			env.DB.prepare("SELECT count(*) AS n FROM sessions").first<{ n: number }>("n");
		await cleanUp(env.DB, Date.now() - DAY);
		const before = Number(await count());
		await cleanUp(env.DB);
		expect(await count()).toBe(before - 1);
		expect((await person.call("GET", "/auth/me")).status).toBe(200);
	});
});
