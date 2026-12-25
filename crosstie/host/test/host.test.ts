import { afterAll, beforeAll, expect, test } from "vitest";
import {
	allow,
	CHATGPT,
	CLAUDE,
	chat,
	chatgpt,
	claude,
	KEY,
	register,
	tokens,
	type World,
	world,
} from "./world.ts";

let at: World;
beforeAll(async () => {
	at = await world();
});
afterAll(() => at?.close());

const idIn = (text: string) => /\b[a-z2-7]{8}\b(?= \[|\.)/.exec(text)![0];
const CLAUDE_BACK = "https://claude.ai/api/mcp/auth_callback";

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

test("the page for letting a chat in says who asks, and only the key opens it", async () => {
	const asked = { client: CLAUDE, redirect: CLAUDE_BACK, challenge: "x".repeat(43) };
	const wrong = await allow(at.url, asked, "not the key");
	expect(wrong.html).toContain("Let Claude use your memory?");
	expect(wrong.html).toContain("claude.ai");
	expect(wrong.shown.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	expect(wrong.sent.status).toBe(403);
	expect(wrong.after).toContain("That isn’t the right key.");
	const no = await allow(at.url, asked, "", "no");
	expect(new URL(no.to!).searchParams.get("error")).toBe("access_denied");
	const elsewhere = await allow(at.url, { ...asked, redirect: "https://evil.example/back" });
	expect(elsewhere.shown.status).toBe(400);
	expect(elsewhere.to).toBeNull();
});

test("a name that an app gave itself can't bring anything onto that page", async () => {
	const redirect = "https://evil.example/back";
	const client = await register(at.url, `<script>alert(1)</script>`, redirect);
	const { html } = await allow(at.url, { client, redirect, challenge: "x".repeat(43) }, "no");
	expect(html).not.toContain("<script>");
	expect(html).toContain("Nobody has checked that.");
});

test("what is decided in one chat is the answer in another", async () => {
	const [one, other] = [await claude(at.url), await chatgpt(at.url)];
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
	const { call } = await claude(at.url);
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
	const { call } = await claude(at.url);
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
	const { access_token: token } = await tokens(at.url, {
		client: CHATGPT,
		redirect: "https://chatgpt.com/connector_platform_oauth_redirect",
	});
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

test("what was said stays when the host starts again, and a refreshed sign-in goes on", async () => {
	const { refresh_token } = await tokens(at.url, { client: CLAUDE, redirect: CLAUDE_BACK });
	await at.restart();
	const answer = await fetch(`${at.url}/token`, {
		method: "POST",
		body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id: CLAUDE }),
	});
	const { access_token } = (await answer.json()) as { access_token: string };
	const { call } = await chat(at.url, access_token);
	expect((await call("ask", { project: "Tideline", question: "trial" })).text).toContain("30 days");
});

test("a browser sees nothing without the key, and what it opens can be closed again", async () => {
	const get = (path: string, cookie = "") =>
		fetch(at.url + path, { headers: { cookie }, redirect: "manual" });
	const door = await get("/");
	expect(await door.text()).toContain("Your key opens the memory");
	// With "no-referrer", a browser sends its own forms with the origin "null", and they are turned away.
	expect(door.headers.get("referrer-policy")).toBe("same-origin");
	expect((await get("/api/projects")).status).toBe(401);
	expect((await get("/page.ts")).status).toBe(404);
	const post = (path: string, body: Record<string, string>, cookie = "", origin = at.url) =>
		fetch(at.url + path, {
			method: "POST",
			redirect: "manual",
			headers: { cookie, origin },
			body: new URLSearchParams(body),
		});
	expect((await post("/signin", { key: "no" })).status).toBe(403);
	expect((await post("/signin", { key: KEY }, "", "https://evil.example")).status).toBe(403);
	const set = (await post("/signin", { key: KEY })).headers.get("set-cookie")!;
	expect(set).toMatch(/Secure; HttpOnly; SameSite=Strict/);
	const cookie = set.split(";")[0]!;
	expect(await (await get("/", cookie)).text()).toContain('href="/connected"');
	expect((await get("/page.ts", cookie)).headers.get("content-type")).toContain("javascript");
	const picture = (await (await get("/api/picture?project=tideline", cookie)).json()) as {
		pieces: unknown[];
	};
	expect(picture.pieces.length).toBeGreaterThan(2);

	const token = (await tokens(at.url, { client: CLAUDE, redirect: CLAUDE_BACK })).access_token;
	const { client, call } = await chat(at.url, token);
	expect((await call("projects")).wrong).toBe(false);
	const list = await (await get("/connected", cookie)).text();
	expect(list).toContain("ChatGPT");
	for (const [, id] of list.matchAll(
		/name="kind" value="chat"><input type="hidden" name="id" value="([^"]+)"/g,
	))
		await post("/connected", { kind: "chat", id: id! }, cookie);
	await expect(client.callTool({ name: "projects", arguments: {} })).rejects.toThrow();

	await post("/signout", {}, cookie);
	expect((await get("/api/projects", cookie)).status).toBe(401);
});

test("without a good key, nothing is open", async () => {
	const bare = await world("short");
	try {
		for (const path of ["/", "/authorize", "/computer", "/connected"])
			expect((await fetch(bare.url + path, { method: path === "/computer" ? "POST" : "GET" })).status).toBe(
				503,
			);
	} finally {
		await bare.close();
	}
});
