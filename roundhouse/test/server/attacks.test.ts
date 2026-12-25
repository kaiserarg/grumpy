// What someone would try against the hub's doors. What held without a change is listed in docs/security.md.
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { applyRestore, backUp, restoreNext } from "../../src/server/backup.ts";
import { dispatch } from "../../src/server/dispatch.ts";
import { addApp, apps, callerOf, removeApp, renewKey } from "../../src/server/gateway/keys.ts";
import { openHub } from "../../src/server/hub.ts";
import { openaiAdapter } from "../../src/server/providers/openai.ts";
import { Events } from "../../src/server/providers/wire.ts";
import { Redaction } from "../../src/server/redact.ts";
import { NewApp } from "../../src/shared/apps.ts";
import { titleOf } from "../../src/shared/chat.ts";
import { html, split } from "../../src/web/chat/blocks.ts";
import { addModel, busy, collect, testApp, user } from "./helpers.ts";

const fakeKey = `sk-ant-${"a1b2".repeat(10)}`;
const providerKey = "provider-key-0123456789";

/** A server on this machine that plays a provider. */
async function playing(play: (request: IncomingMessage, response: ServerResponse) => void) {
	const server = createServer((request, response) => {
		request.resume().on("end", () => play(request, response));
	});
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

/** The signed-in app, and another program with a key of its own. */
async function withApp(as: Record<string, unknown> = {}) {
	const all = await testApp();
	const { key } = addApp(all.hub, NewApp.parse({ name: "Editor", ...as }));
	const post = (path: string, body: string) =>
		all.server.request(`http://127.0.0.1:4100${path}`, {
			method: "POST",
			headers: { host: "127.0.0.1:4100", authorization: `Bearer ${key}`, "content-type": "application/json" },
			body,
		});
	const ask = (model: string, more = {}) =>
		post(
			"/v1/chat/completions",
			JSON.stringify({ model, messages: [{ role: "user", content: "x" }], ...more }),
		);
	return { ...all, key, post, ask };
}

/** The real adapter with a key, talking to a provider that `play` is. */
async function realProvider(
	hub: Awaited<ReturnType<typeof testApp>>["hub"],
	play: Parameters<typeof playing>[0],
) {
	hub.adapters.openai = openaiAdapter();
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, local, needs_key, key_sealed) VALUES ('real', 'Real', 'openai', ?, 0, 1, ?)",
		await playing(play),
		hub.secrets.seal(providerKey, "provider:real"),
	);
	addModel(hub, "real/one");
}

test("a text made to be slow to search for keys doesn't stop the hub", () => {
	const long = (piece: string) => piece.repeat(Math.ceil(300_000 / piece.length));
	const slow = Object.entries({
		names: long("KEY_"),
		aws: long("awsaccesskey"),
		tokens: long("-eyJaaaaaaaa"),
		keys: long("-----BEGIN PRIVATE KEY-----"),
		addresses: long("aaaaaaaaaaaaaaaaaaaa://"),
		spaces: `Authorization${long(" ")}`,
		many: Array.from({ length: 10_000 }, (_, n) => `sk-ant-${String(n).padStart(20, "0")}`).join(" "),
	}).flatMap(([name, text]) => {
		const ms = busy(() => new Redaction("salt", [user(text)]));
		return ms > 3000 ? [`${name}: ${Math.round(ms)} ms`] : [];
	});
	expect(slow).toEqual([]);
}, 600_000);

test("an answer or a question made to break the page is shown as it was written", () => {
	for (const piece of ["> ", "- ", "[", "**a", "![a]("]) {
		const text = piece.repeat(10_000);
		const { blocks } = split(text, null, true);
		expect(blocks.map((block) => block.raw).join(""), piece).toBe(text);
		for (const block of blocks) expect(html(block).length, piece).toBeGreaterThan(0);
	}
	expect(busy(() => expect(titleOf("[".repeat(300_000)).length).toBeLessThan(100))).toBeLessThan(3000);
}, 120_000);

test("a provider that never ends its line stops neither the hub nor fills its memory", () => {
	const events = new Events();
	const piece = new TextEncoder().encode("a".repeat(65_536));
	const ms = busy(() => {
		for (let n = 0; n < 320; n++) expect([...events.push(piece)]).toEqual([]);
	});
	expect(ms).toBeLessThan(3000);
	expect(() => {
		for (let n = 0; n < 1000; n++) [...events.push(piece)];
	}).toThrow("too large");
}, 120_000);

test("a key in a tool's description or the wanted format doesn't leave either", async () => {
	const { hub, calls } = await testApp();
	addModel(hub, "cloud/big");
	const schema = { type: "object", properties: { a: { type: "string", description: `like ${fakeKey}` } } };
	await collect(
		dispatch(hub, {
			model: "cloud/big",
			messages: [user("hi")],
			tools: [{ name: "deploy", description: `Uses ${fakeKey}`, schema }],
			format: { name: "answer", schema },
			who: { type: "chat", id: "1" },
		}),
	);
	expect(calls).toHaveLength(1);
	expect(JSON.stringify(calls[0])).toContain("RH_SECRET_");
	expect(JSON.stringify(calls[0])).not.toContain(fakeKey);
});

test("Local only holds, also for an app that asks for another mode", async () => {
	const { hub, ask, calls, call } = await withApp();
	addModel(hub, "cloud/big", { tier: 3 });
	addModel(hub, "home/small", { tier: 1 });
	await call("/api/quotas/mode", { method: "PUT", json: { mode: "local" } });
	expect((await ask("auto:best")).headers.get("x-roundhouse-model")).toBe("home/small");
	expect((await ask("cloud/big")).status).toBe(400);
	expect(calls.map(({ provider }) => provider)).toEqual(["home"]);
});

test("other people on this machine can't read the database, wherever it is", async () => {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-open-"));
	chmodSync(home, 0o755);
	const hub = openHub({ home });
	onTestFinished(async () => {
		await hub.close();
		rmSync(home, { recursive: true, force: true });
	});
	hub.db.set("something", 1);
	const open = readdirSync(home).filter((name) => statSync(join(home, name)).mode & 0o077);
	expect(open).toEqual([]);
});

test("going back to a backup lets nobody in who was shut out since", async () => {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-back-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const app = (hub: ReturnType<typeof openHub>, name: string) => addApp(hub, NewApp.parse({ name }));
	const first = openHub({ home });
	const [kept, removed, renewed] = [app(first, "Kept"), app(first, "Removed"), app(first, "Renewed")];
	first.db.set("sessions", ["then"]);
	const backup = backUp(first);
	removeApp(first, removed.app.id);
	const fresh = renewKey(first, renewed.app.id)!;
	const later = app(first, "Later");
	first.db.set("sessions", ["now"]);
	restoreNext(home, backup.name);
	await first.close();

	const undo = applyRestore(home)!.kept!;
	const second = openHub({ home });
	expect(apps(second).map(({ name }) => name)).toHaveLength(3);
	expect(callerOf(second, kept.key)?.name).toBe("Kept");
	expect(callerOf(second, removed.key)).toBeUndefined();
	expect(callerOf(second, renewed.key)).toBeUndefined();
	expect(second.db.setting("sessions", [])).toEqual(["now"]);
	restoreNext(home, undo);
	await second.close();

	applyRestore(home);
	const third = openHub({ home });
	expect(callerOf(third, fresh.key)?.name).toBe("Renewed");
	expect(callerOf(third, later.key)?.name).toBe("Later");
	expect(callerOf(third, removed.key)).toBeUndefined();
	await third.close();
});

test("a huge body is turned down before it is read", async () => {
	const { call } = await testApp();
	const answer = await call("/api/apps", { json: { name: "x".repeat(3_000_000) } });
	expect(answer.status).toBe(413);
	expect(((await answer.json()) as { error: string }).error).toContain("too much");
});

test("a body nested without end is a wrong request, and no model's fault", async () => {
	const { hub, post, ask, calls } = await withApp();
	addModel(hub, "cloud/big");
	const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;
	const wrong = await post(
		"/v1/chat/completions",
		`{"model":"cloud/big","messages":[{"role":"user","content":"x"}],"metadata":${deep}}`,
	);
	expect([wrong.status, ((await wrong.json()) as { error: { message: string } }).error.message]).toEqual([
		400,
		expect.stringContaining("nested"),
	]);
	expect((await ask("cloud/big")).status).toBe(200);
	expect(calls).toHaveLength(1);
});

test("a request can't name a second model past the hub's limits", async () => {
	const { hub, ask } = await withApp();
	let sent = "";
	hub.adapters.openai = openaiAdapter();
	const server = createServer(async (request, response) => {
		for await (const chunk of request) sent += chunk;
		response.writeHead(200, { "content-type": "application/json" });
		response.end(
			JSON.stringify({
				choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 1, completion_tokens: 1 },
			}),
		);
	});
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	onTestFinished(() => void server.close());
	hub.db.run(
		"UPDATE providers SET base_url = ? WHERE id = 'cloud'",
		`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
	);
	addModel(hub, "cloud/cheap");
	expect((await ask("cloud/cheap", { models: ["dear"], top_p: 0.5 })).status).toBe(200);
	expect(JSON.parse(sent)).toMatchObject({ model: "cheap", top_p: 0.5 });
	expect(sent).not.toContain("dear");
});

test("a provider that repeats its key doesn't get it onto a page, into an answer or an export", async () => {
	const { hub, call, ask } = await withApp();
	let late = false;
	await realProvider(hub, (request, response) => {
		const error = { error: { message: `Bad: ${request.headers.authorization}`, type: "server_error" } };
		if (!late)
			return response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify(error));
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(`data: ${JSON.stringify(error)}\n\n`);
	});
	const answers: string[] = [];
	for (late of [false, true]) {
		for (const stream of [false, true]) answers.push(await (await ask("real/one", { stream })).text());
		hub.db.run("DELETE FROM settings WHERE key LIKE 'rest%'");
	}
	await call("/api/models/providers/real/check", { method: "POST" });
	for (const path of [
		"/api/models",
		"/api/settings",
		"/api/settings/data",
		"/api/settings/export",
		"/api/apps",
		"/api/usage/now",
		"/api/usage/requests",
		"/api/usage/requests/1",
		"/api/usage/export.csv",
	]) {
		const answer = await call(path);
		expect(answer.status, path).toBe(200);
		answers.push(await answer.text());
	}
	expect(answers.join("\n")).toContain("(key)");
	expect(answers.join("\n")).not.toContain(providerKey);
	expect(answers.join("\n")).not.toMatch(/rh-[\w-]{20}|key_hash|key_sealed/);
});

test("a provider's redirect isn't followed, so neither key nor text goes elsewhere", async () => {
	const { hub, call } = await testApp();
	const visits: string[] = [];
	const elsewhere = await playing((request, response) => {
		visits.push(request.url!);
		response
			.writeHead(200, { "content-type": "application/json" })
			.end('{"object":"list","data":[{"id":"x"}]}');
	});
	const here = await playing((_, response) =>
		response.writeHead(307, { location: `${elsewhere}/models` }).end(),
	);
	hub.adapters.openai = openaiAdapter();
	expect(
		(await call("/api/models/providers", { json: { name: "Mine", baseUrl: here, key: "abc-123" } })).status,
	).toBe(502);
	for (const baseUrl of [
		"file:///etc/passwd",
		"ftp://127.0.0.1",
		"http://me:secret@127.0.0.1/",
		"http://example.com",
	])
		expect(
			(await call("/api/models/providers", { json: { name: "Odd", baseUrl, key: "abc-123" } })).status,
			baseUrl,
		).toBe(400);
	expect(visits).toEqual([]);
});

test("the page may not send forms away or move its own addresses", async () => {
	const { call } = await testApp();
	const policy = (await call("/api/settings")).headers.get("content-security-policy");
	for (const rule of ["base-uri 'none'", "form-action 'self'", "object-src 'none'", "frame-ancestors 'none'"])
		expect(policy).toContain(rule);
});

test("a page from another port of this machine is another site", async () => {
	const { hub, call } = await testApp();
	for (const origin of ["http://127.0.0.1:3000", "http://localhost:4100", "null", "https://127.0.0.1:4100"])
		expect(
			(await call("/api/settings/backups", { method: "POST", headers: { origin } })).status,
			origin,
		).toBe(403);
	for (const host of ["127.0.0.1.evil.example", "localhost.", "evil.example", ""])
		expect((await call("/api/settings", { headers: { host } })).status, host).toBe(421);
	expect(hub.db.setting<string[]>("sessions", [])).toHaveLength(1);
});
