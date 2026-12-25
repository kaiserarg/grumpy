import { afterAll, beforeAll, expect, test } from "vitest";
import {
	APP,
	allow,
	Browser,
	chat,
	ask as exchange,
	person,
	register,
	SET,
	signed,
	tokens,
	type World,
	world,
} from "./world.ts";

let at: World;
beforeAll(async () => {
	at = await world();
	await person(at, "ann");
});
afterAll(() => at?.close());

const idIn = (text: string) => /\b[a-z2-7]{8}\b(?= \[|\.)/.exec(text)![0];
const challenge = "x".repeat(43);

test("a chat that isn't signed in is told where to do that, and a wrong token gets nothing", async () => {
	const post = (headers: Record<string, string> = {}) =>
		fetch(`${at.url}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
	const answer = await post();
	expect(answer.status).toBe(401);
	const where = /resource_metadata="([^"]+)"/.exec(answer.headers.get("www-authenticate")!)![1]!;
	const about = (await (await fetch(where)).json()) as { resource: string; authorization_servers: string[] };
	// Claude compares this with what the person typed.
	expect(about.resource).toBe(`${at.url}/mcp`);
	const server = (await (
		await fetch(`${about.authorization_servers[0]}/.well-known/oauth-authorization-server`)
	).json()) as Record<string, unknown>;
	expect(server).toMatchObject({
		client_id_metadata_document_supported: true,
		code_challenge_methods_supported: ["S256"],
		authorization_response_iss_parameter_supported: true,
	});
	expect(server.token_endpoint_auth_methods_supported).toContain("none");
	expect((await post({ authorization: "Bearer made:up:token" })).status).toBe(401);
});

test("the page for letting a chat in says who asks, and saying no leads back", async () => {
	const { shown, end } = await allow(at, { ...APP.claude, challenge }, "ann", "no");
	expect(shown.html).toContain("Let Claude use your memory?");
	expect(shown.html).toContain("claude.ai");
	expect(shown.answer.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	// With "no-referrer", a browser sends its own forms with the origin "null", and they are turned away.
	expect(shown.answer.headers.get("referrer-policy")).toBe("same-origin");
	expect(new URL(end.to!).searchParams.get("error")).toBe("access_denied");
	const redirect = "https://evil.example/back";
	expect((await allow(at, { ...APP.claude, redirect, challenge }, "ann")).shown.status).toBe(400);
	// A name that an app gave itself can't bring anything onto that page.
	const client = await register(at.url, "<script>alert(1)</script>", redirect);
	const named = await allow(at, { client, redirect, challenge }, "ann", "no");
	expect(named.shown.html).not.toContain("<script>");
	expect(named.shown.html).toContain("Nobody has checked that.");
});

test("someone new who comes from a chat hears what is free and what isn't, pays, and is back in the chat", async () => {
	const { end, browser } = await allow(at, { ...APP.claude, challenge }, "new");
	expect(end.html).toContain("On your computer: free");
	expect(end.html).toContain("Chats on the web and on your phone can’t reach it there.");
	expect(end.html).toContain("In the cloud: $4 a month");
	// Saying so isn't paying.
	expect((await browser.go("/paid")).status).toBe(400);
	const sent = await browser.go("/start", {});
	expect(sent.to).toMatch(/^https:\/\/checkout\.stripe\.com\/cs_test_/);
	expect((await browser.go("/paid")).status).toBe(400);
	const back = await browser.follow(Promise.resolve(sent), "new");
	expect(back.to).toMatch(/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?.*code=/);
});

test("what is decided in one chat is the answer in another", async () => {
	const [one, other] = [await signed(at, "claude", "ann"), await signed(at, "chatgpt", "ann")];
	expect((await one.call("ask")).text).toContain("no project yet");
	await one.call("new_project", { name: "Tideline" });
	const { text } = await one.call("decide", {
		subject: "pricing.trial",
		answer: "The trial lasts 14 days.",
		value: "14",
		why: "Most teams weren't set up after a week.",
	});
	const first = idIn(text);
	expect((await other.call("ask", { question: "pricing.trial" })).text).toContain("14 days");
	// Nobody changes what they haven't read.
	const over = { subject: "pricing.trial", answer: "The trial lasts 30 days.", why: "Sales asked." };
	expect(await other.call("decide", over)).toMatchObject({ wrong: true });
	expect((await other.call("decide", { ...over, replaces: [first] })).wrong).toBe(false);
	const now = (await one.call("ask", { question: "pricing.trial" })).text;
	expect(now).toContain("30 days");
	const { text: shown } = await one.call("show", {
		id: idIn((await one.call("changes", { since: "2026-01-01" })).text),
	});
	expect(shown).toContain("by ChatGPT");
});

test("with several projects, a chat has to say which", async () => {
	const { call } = await signed(at, "claude", "ann");
	await call("new_project", { name: "Second" });
	expect(await call("new_project", { name: "second" })).toMatchObject({ wrong: true });
	const { text, wrong } = await call("ask");
	expect(wrong).toBe(true);
	expect(text).toContain("Second, Tideline");
	expect((await call("ask", { project: "tideline" })).text).toContain("30 days");
	expect((await call("ask", { project: "Third" })).wrong).toBe(true);
	expect((await call("projects")).text).toContain("Second (0 facts and decisions)");
});

test("a page names its facts, and says when they change", async () => {
	const { call } = await signed(at, "claude", "ann");
	const { text } = await call("decide", {
		project: "Tideline",
		subject: "pricing.seat",
		answer: "A seat costs $9.",
		why: "Cheap.",
	});
	const id = idIn(text);
	const page = { project: "Tideline", title: "Pricing", question: "What does it cost?" };
	expect(await call("save_page", { ...page, body: "It costs $9 [zzzzzzzz]." })).toMatchObject({
		wrong: true,
	});
	expect(await call("save_page", { ...page, body: "It costs $9." })).toMatchObject({ wrong: true });
	const saved = await call("save_page", {
		...page,
		body: `# Pricing\n\nA seat is $9 [${id}].\n\nIt is popular.`,
	});
	expect(saved.text).toContain("- It is popular.");
	const name = /Saved as (\S+)\./.exec(saved.text)![1]!;
	expect(saved.text).toContain(`${at.url}/?project=Tideline#page=${name}`);
	await call("decide", {
		project: "Tideline",
		subject: "pricing.seat",
		answer: "A seat costs $12.",
		why: "Costs.",
		replaces: [id],
	});
	expect((await call("page", { project: "Tideline", page: name })).text).toMatch(
		/Changed since then:\n.*\n?.*Now: \w+ A seat costs \$12\./,
	);
	expect((await call("page", { project: "Tideline" })).text).toContain("1 of its facts changed since");
	// What pages say isn't known to anyone who asks what is true.
	expect((await call("ask", { project: "Tideline", question: "popular" })).text).not.toContain(
		"It is popular",
	);
	await call("delete_page", { project: "Tideline", page: name });
	expect((await call("page", { project: "Tideline", page: name })).wrong).toBe(true);
});

test("a chat of last year's protocol works too, and says what only reads", async () => {
	const { access_token: token } = await tokens(at, APP.chatgpt, "ann");
	const ask = async (method: string, params: object) => {
		const answer = await fetch(`${at.url}/mcp`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const text = await answer.text();
		return JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!).result;
	};
	const hello = await ask("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "old", version: "1" },
	});
	expect(hello.instructions).toContain("one current answer");
	const { tools } = await ask("tools/list", {});
	const only = tools.filter(
		(tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint,
	);
	expect(only.map(({ name }: { name: string }) => name).sort()).toEqual([
		"ask",
		"changes",
		"page",
		"projects",
		"show",
	]);
	const called = await ask("tools/call", { name: "projects", arguments: {} });
	expect(called.content[0].text).toContain("Tideline");
});

test("nobody gets to what is someone else's", async () => {
	const browser = await person(at, "bob");
	const bob = await signed(at, "claude", "bob");
	expect((await bob.call("projects")).text).toContain("none yet");
	expect((await bob.call("ask", { project: "Tideline" })).wrong).toBe(true);
	await bob.call("new_project", { name: "Tideline" });
	expect((await bob.call("ask", { question: "pricing.trial" })).text).toContain("Nobody has settled");
	expect((await browser.go("/api/projects")).html).toBe('[{"name":"Tideline","pieces":0}]');
	expect((await browser.go("/api/pages?project=Second")).status).toBe(404);
	expect((await browser.go("/download?project=Second")).status).toBe(404);
	expect((await browser.go("/pay", {})).to).toBe("https://billing.stripe.com/cus_bob");
	// Nor can one take away what connects another.
	const ann = await signed(at, "claude", "ann");
	const hers = new Browser(at);
	await hers.signIn("ann");
	const { html } = await hers.go("/connected");
	expect(html).not.toContain("bob");
	const ids = [...html.matchAll(/name="kind" value="chat"><input type="hidden" name="id" value="([^"]+)"/g)];
	expect(ids.length).toBeGreaterThan(0);
	for (const [, id] of ids) await browser.go("/disconnect", { kind: "chat", id: id! });
	expect((await ann.call("ask", { project: "Tideline", question: "pricing.trial" })).text).toContain(
		"30 days",
	);
	// Deleting one leaves the other.
	await browser.go("/erase", {});
	expect((await bob.call("projects")).text).toContain("Tideline");
	await browser.go("/erase", { sure: "yes" });
	await expect(bob.call("projects")).rejects.toThrow();
	expect((await browser.go("/api/projects")).status).toBe(401);
	expect((await (await signed(at, "claude", "bob")).call("projects")).text).toContain("none yet");
	expect((await ann.call("projects")).text).toContain("Tideline");
});

test("a memory that nobody pays for any more can be read and taken along, but not changed", async () => {
	const browser = await person(at, "pat");
	const { call } = await signed(at, "claude", "pat");
	await call("new_project", { name: "P" });
	await call("decide", { subject: "a.one", answer: "The colour is green.", why: "x" });
	at.outside.subscriptions.set("pat", "canceled");
	// It is asked once a day, or when the person looks at their page.
	await at.dayAfter();
	const refused = await call("decide", { subject: "a.two", answer: "The shape is round.", why: "x" });
	expect(refused).toMatchObject({ wrong: true });
	expect(refused.text).toContain("isn't paid for");
	expect((await call("new_project", { name: "Q" })).wrong).toBe(true);
	expect((await call("ask")).text).toContain("green");
	expect((await browser.go("/download?project=P")).html).toContain("The colour is green.");
	expect((await browser.go("/connected")).html).toContain("Go on for $4 a month");
	await browser.follow(browser.go("/start", {}), "pat");
	expect((await call("decide", { subject: "a.two", answer: "The shape is round.", why: "x" })).wrong).toBe(
		false,
	);
});

test("no other site can press a button, and nothing sealed can be made up", async () => {
	const browser = await person(at, "fay");
	expect((await browser.go("/signout", {}, "https://evil.example")).status).toBe(403);
	const mine = browser.cookies.get("__Host-crosstie")!;
	const flipped = Buffer.from(mine, "base64url");
	flipped[20]! ^= 1;
	browser.cookies.set("__Host-crosstie", flipped.toString("base64url"));
	expect((await browser.go("/api/projects")).status).toBe(401);
	// Neither does one kind of cookie do for the other, nor for a computer.
	browser.cookies.set("__Host-crosstie-trip", mine);
	expect((await browser.go("/back?code=x&state=y")).status).toBe(400);
	const headers = { authorization: `Bearer ${mine}` };
	expect((await fetch(`${at.url}/projects`, { method: "POST", headers })).status).toBe(401);
	// Signed out is signed out, also for someone who kept the cookie.
	browser.cookies.set("__Host-crosstie", mine);
	expect((await browser.go("/api/projects")).status).toBe(200);
	await browser.go("/signout", {});
	browser.cookies.set("__Host-crosstie", mine);
	expect((await browser.go("/api/projects")).status).toBe(401);
	expect((await browser.go("/page.ts")).status).toBe(404);
});

test("a refreshed sign-in goes on after a restart, and ends when the person disconnects it", async () => {
	const first = await tokens(at, APP.claude, "ann");
	await at.restart();
	const refresh = (refresh_token: string) =>
		exchange(at, { grant_type: "refresh_token", refresh_token, client_id: APP.claude.client });
	const next = await refresh(first.refresh_token);
	const { call, client } = await chat(at.url, next.access_token);
	expect((await call("ask", { project: "Tideline", question: "trial" })).text).toContain("30 days");
	const browser = new Browser(at);
	await browser.signIn("ann");
	const { html } = await browser.go("/connected");
	for (const [, id] of html.matchAll(
		/name="kind" value="chat"><input type="hidden" name="id" value="([^"]+)"/g,
	))
		await browser.go("/disconnect", { kind: "chat", id: id! });
	await expect(client.callTool({ name: "projects", arguments: {} })).rejects.toThrow();
	expect((await refresh(next.refresh_token)).error).toBe("invalid_grant");
});

test("a key for real money does nothing by itself, and whoever runs it needn't pay", async () => {
	const other = await world({
		...SET,
		STRIPE_KEY: "sk_live_1",
		FREE_FOR: "someone@example.com, Me@example.com",
	});
	try {
		const { end, browser } = await allow(other, { ...APP.claude, challenge }, "guest");
		expect(end.html).toContain("doesn’t take anyone new");
		expect((await browser.go("/start", {})).html).toContain("doesn’t take anyone new");
		const me = await signed(other, "claude", "me");
		expect((await me.call("new_project", { name: "Mine" })).wrong).toBe(false);
	} finally {
		await other.close();
	}
});
