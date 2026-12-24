import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { cleanUp } from "../../src/worker/cleanup";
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
		const statuses = [];
		for (let i = 0; i < 125; i++) {
			statuses.push((await person.call("POST", "/workspaces", {})).status);
		}
		expect(statuses[100]).toBe(400);
		expect(statuses.at(-1)).toBe(429);
		expect((await person.call("GET", "/auth/me")).status).toBe(200);
		const { person: other } = await account();
		expect((await other.call("POST", "/workspaces", {})).status).toBe(400);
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
		await env.DB.exec("DELETE FROM tries");
		const office = new Person();
		const { email } = await account();
		for (let i = 0; i < 25; i++) expect(await signIn(office, email)).toBe(200);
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

describe("clean-up", () => {
	it("deletes what has expired and keeps the rest", async () => {
		const { person } = await account();
		const { person: gone } = await account();
		const me = await gone.call<{ user: { id: string } }>("GET", "/auth/me");
		await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
			.bind(Date.now() - DAY, me.data.user.id)
			.run();
		const count = () =>
			env.DB.prepare("SELECT count(*) AS n FROM sessions").first<{ n: number }>("n");
		const before = Number(await count());
		await cleanUp(env.DB);
		expect(await count()).toBe(before - 1);
		expect((await person.call("GET", "/auth/me")).status).toBe(200);
	});
});
