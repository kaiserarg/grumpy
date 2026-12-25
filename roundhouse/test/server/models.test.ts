import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { type Adapter, type Listed, ProviderError } from "../../src/server/providers/adapter.ts";
import {
	billions,
	catalog,
	keepListed,
	matcher,
	readList,
	tierOf,
} from "../../src/server/providers/catalog.ts";
import { addKnown, check, noticed } from "../../src/server/providers/health.ts";
import { openai } from "../../src/server/providers/openai.ts";
import { models, providers, saveModel } from "../../src/server/providers/models.ts";
import type { Model } from "../../src/shared/model.ts";
import { addModel, testApp, testHub } from "./helpers.ts";

/** Rows of OpenRouter's real list, fetched on 25 December 2026, without their descriptions. */
const raw = JSON.parse(readFileSync(new URL("fixtures/openrouter-models.json", import.meta.url), "utf8"));
const entries = readList(raw);
const entry = (id: string) => entries.find((one) => one.id === id);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

type Hub = ReturnType<typeof testHub>["hub"];
/** Makes every provider list these, or fail. */
function lists(hub: Hub, list: Adapter["list"] | Listed[]) {
	const adapter = { ...hub.adapters.openai, list: Array.isArray(list) ? async () => list : list };
	hub.adapters = { openai: adapter, anthropic: adapter };
}
const save = (hub: Hub) => hub.db.set("catalog", { at: hub.now().toISOString(), entries });
const get = (hub: Hub, id: string) => models(hub).find((model) => model.id === id);

test("reads OpenRouter's list: prices per million, long prompts, and only what can chat", () => {
	expect(entry("anthropic/claude-haiku-5.5")).toEqual({
		id: "anthropic/claude-haiku-5.5",
		label: "Claude Haiku 5.5",
		context: 1_000_000,
		maxOutput: 128_000,
		images: true,
		tools: true,
		thinking: true,
		price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
		longPrice: [{ over: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
		since: "2026-10-07",
		current: true,
	});
	for (const id of [
		"anthropic/claude-opus-5.6:batch",
		"openrouter/auto",
		"google/lyria-4",
		"google/gemini-nano-banana-3",
	])
		expect(entry(id), id).toBeUndefined();
	// A price by the time of day is not a price for long prompts.
	expect(entry("minimax/minimax-m3.1-flash")?.longPrice).toBeUndefined();
	// The newest of its family, but from March.
	expect(entry("openai/gpt-5.4-mini")?.current).toBe(false);
});

test("one broken row doesn't lose the list", () => {
	expect(readList({ data: [{ id: 5 }, null, ...raw.data] })).toEqual(entries);
	expect(() => readList({ error: "no" })).toThrow();
});

test.each([
	["anthropic", "claude-opus-5-6", "anthropic/claude-opus-5.6"],
	["anthropic", "claude-haiku-4-5-20251001", "anthropic/claude-haiku-4.5"],
	["openai", "gpt-5-2025-08-07", "openai/gpt-5"],
	["google", "models/gemini-4-neon", "google/gemini-4-neon"],
	["groq", "openai/gpt-oss-120b", "openai/gpt-oss-120b"],
	["openrouter", "google/gemma-4-31b-it:free", "google/gemma-4-31b-it:free"],
	["openrouter", "claude-opus-5-6", undefined],
	["openai", "claude-opus-5-6", undefined],
	["openai", "gpt-5-turbo", undefined],
])("%s calls it %s", (provider, name, id) => {
	expect(matcher(entries, provider)(name)?.id).toBe(id);
});

test("the tier follows the price, and the size where there is none", () => {
	const at = (input: number, output: number) => tierOf("x", { input, output }, false);
	expect([at(4, 20), at(2, 10), at(0.1, 0.5)]).toEqual([3, 2, 1]);
	expect(tierOf("qwen3:1.7b", null, true)).toBe(1);
	expect(tierOf("Qwen3.8-27B-Q4_K_M", null, true)).toBe(2);
	expect(tierOf("gpt-oss-120b", null, true)).toBe(3);
	expect(tierOf("nemotron-ultra-550b-a55b:free", { input: 0, output: 0 }, false)).toBe(3);
	expect(tierOf("mystery", null, true)).toBe(1);
	expect([billions("mixtral-8x7b"), billions("qwen4-35b-a3b"), billions("web3b2b"), billions("phi")]).toEqual(
		[56, 35, null, null],
	);
});

test("a first start without a network has prices for the current models", () => {
	const { hub } = testHub();
	const current = catalog(hub).entries.filter((one) => one.current);
	for (const maker of ["anthropic/", "openai/", "google/"])
		expect(current.some((one) => one.id.startsWith(maker) && one.price.input !== null)).toBe(true);
});

test("a known provider: current models start on, the rest are there but off", () => {
	const { hub } = testHub();
	addKnown(hub);
	save(hub);
	keepListed(hub, { id: "openai", local: false }, [
		{ name: "gpt-6.2-sol" },
		{ name: "gpt-6.2-sol-2026-11-17" },
		{ name: "gpt-5" },
		{ name: "gpt-new-thing" },
		{ name: "text-embedding-3-large" },
		{ name: "gpt-image-2" },
	]);
	expect(models(hub).map((model) => [model.name, model.enabled, model.price.input])).toEqual([
		["gpt-5", false, 1.25],
		["gpt-6.2-sol", true, 2],
		["gpt-6.2-sol-2026-11-17", false, 2],
		["gpt-new-thing", false, null],
	]);
});

test("someone else's server: everything on, and no invented price", () => {
	const { hub } = testHub();
	save(hub);
	keepListed(hub, { id: "cloud", local: false }, [{ name: "openai/gpt-oss-120b" }]);
	expect(get(hub, "cloud/openai/gpt-oss-120b")).toMatchObject({
		enabled: true,
		context: 131_072,
		tools: true,
		price: { input: null },
	});
	keepListed(hub, { id: "home", local: true }, [{ name: "qwen3:1.7b", context: 40_960, tools: true }]);
	expect(get(hub, "home/qwen3:1.7b")).toMatchObject({
		price: { input: 0 },
		tier: 1,
		enabled: true,
		local: true,
	});
});

test("what a person changed stays when the catalog changes, and can be undone", async () => {
	const { hub, call } = await testApp();
	addKnown(hub);
	save(hub);
	const list = () => keepListed(hub, { id: "anthropic", local: false }, [{ name: "claude-haiku-5-5" }]);
	list();
	const id = "anthropic/claude-haiku-5-5";
	const json = { enabled: false, price: { input: 0.2 } };
	const changed = (await (await call(`/api/models/entry/${id}`, { method: "PATCH", json })).json()) as Model;
	expect(changed).toMatchObject({ enabled: false, edited: true, price: { input: 0.2, output: 0.5 } });
	expect(changed.longPrice).toBeUndefined();
	const context = 2_000_000;
	hub.db.set("catalog", {
		at: hub.now().toISOString(),
		entries: entries.map((one) => ({ ...one, context, price: { ...one.price, input: 9, output: 0.6 } })),
	});
	expect(list()).toBe(true);
	expect(list()).toBe(false); // nothing new, so no page has to read again
	expect(get(hub, id)).toMatchObject({ enabled: false, context, price: { input: 0.2, output: 0.6 } });
	// The way the page's client writes ids.
	const undone = await call(`/api/models/edits/${encodeURIComponent(id)}`, { method: "DELETE" });
	expect(await undone.json()).toMatchObject({ enabled: false, edited: false, price: { input: 9 } });
	expect((await call("/api/models/entry/anthropic/nope", { method: "PATCH", json })).status).toBe(404);
	expect((await call(`/api/models/entry/${id}`, { method: "PATCH", json: { tier: 9 } })).status).toBe(400);
	expect((await call(`/api/models/entry/${id}`, { method: "PATCH", json: { found: "x" } })).status).toBe(400);
});

test("a model its provider stopped listing is hidden: at once on this machine, after a week in the cloud", () => {
	let now = new Date("2026-12-01T00:00:00Z");
	const { hub } = testHub({ now: () => now });
	const both = [{ name: "stays" }, { name: "goes" }];
	const names = () => models(hub).map((model) => model.id);
	keepListed(hub, { id: "home", local: true }, both);
	keepListed(hub, { id: "home", local: true }, both.slice(0, 1));
	expect(names()).toEqual(["home/stays"]);
	keepListed(hub, { id: "cloud", local: false }, both);
	now = new Date("2026-12-07T00:00:00Z");
	keepListed(hub, { id: "cloud", local: false }, both.slice(0, 1));
	expect(names()).toContain("cloud/goes");
	now = new Date("2026-12-08T00:00:01Z");
	keepListed(hub, { id: "cloud", local: false }, both.slice(0, 1));
	expect(names()).not.toContain("cloud/goes");
	keepListed(hub, { id: "cloud", local: false }, both);
	expect(names()).toContain("cloud/goes");
});

test("a key is tried before it is kept, and never comes back", async () => {
	const { hub, call } = await testApp();
	addKnown(hub);
	const put = (json: unknown) => call("/api/models/providers/anthropic/key", { method: "PUT", json });
	lists(hub, async (at) => {
		if (at.key !== "good-key-1") throw new ProviderError("auth", `Wrong key ${at.key}.`);
		return [{ name: "claude-opus-5-6" }];
	});
	const wrong = await put({ key: "bad-key-1" });
	expect(wrong.status).toBe(400);
	expect(await wrong.text()).not.toContain("bad-key-1");
	expect(providers(hub).find((one) => one.id === "anthropic")).toMatchObject({
		hasKey: false,
		enabled: false,
	});

	const right = await put({ key: " good-key-1\n" });
	expect(await right.json()).toMatchObject({ hasKey: true, enabled: true, health: "ok" });
	expect(get(hub, "anthropic/claude-opus-5-6")?.enabled).toBe(true);
	expect((await put({ key: "bad-key-1" })).status).toBe(400);
	lists(hub, []);
	expect((await put({ key: "sees-nothing" })).status).toBe(502);
	expect(providers(hub).find((one) => one.id === "anthropic")).toMatchObject({ hasKey: true, health: "ok" });

	const page = await (await call("/api/models")).text();
	const stored = JSON.stringify([
		hub.db.all("SELECT * FROM providers"),
		hub.db.all("SELECT * FROM settings"),
	]);
	for (const text of [page, stored]) expect(text).not.toContain("good-key-1");

	const gone = await call("/api/models/providers/anthropic/key", { method: "DELETE" });
	expect(await gone.json()).toMatchObject({ hasKey: false, enabled: false });
	const json = { enabled: true };
	expect((await call("/api/models/providers/anthropic", { method: "PATCH", json })).status).toBe(409);
});

test("a key in the environment is offered, and used only when asked", async () => {
	for (const name of ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY"])
		vi.stubEnv(name, "");
	vi.stubEnv("OPENAI_API_KEY", "from-the-environment");
	const { hub, call } = await testApp();
	addKnown(hub);
	const offers = async () => ((await (await call("/api/models")).json()) as { offers: unknown }).offers;
	expect(await offers()).toEqual([{ provider: "openai", variable: "OPENAI_API_KEY" }]);
	expect(providers(hub).some((one) => one.hasKey)).toBe(false);
	const put = (provider: string, variable: string) =>
		call(`/api/models/providers/${provider}/key`, { method: "PUT", json: { variable } });
	expect((await put("openai", "HOME")).status).toBe(400);
	expect((await put("anthropic", "OPENAI_API_KEY")).status).toBe(400);
	expect((await put("openai", "OPENAI_API_KEY")).status).toBe(200);
	expect(await offers()).toEqual([]);
});

test("OpenRouter's key is tested by itself, because its list needs none", async () => {
	const { hub, call } = await testApp();
	addKnown(hub);
	const asked = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}", { status: 401 }));
	vi.stubGlobal("fetch", asked);
	const put = () => call("/api/models/providers/openrouter/key", { method: "PUT", json: { key: "k" } });
	expect((await put()).status).toBe(400);
	expect(asked.mock.calls[0]![0]).toBe("https://openrouter.ai/api/v1/key");
	asked.mockImplementation(async () => new Response("{}"));
	lists(hub, [{ name: "anthropic/claude-opus-5.6" }]);
	expect((await put()).status).toBe(200);
});

test("any address can be added once it answers", async () => {
	const { hub, call } = await testApp();
	const add = (json: object) => call("/api/models/providers", { json: { name: "My box!", ...json } });
	const asked: string[] = [];
	lists(hub, async (at) => {
		asked.push(at.baseUrl);
		if (at.baseUrl.endsWith("/v1")) throw new ProviderError("unreachable", "Nothing there.");
		return [{ name: "m" }];
	});
	const added = await add({ baseUrl: "localhost:9999/" });
	expect(await added.json()).toMatchObject({ id: "my-box", baseUrl: "http://127.0.0.1:9999", local: true });
	expect(asked).toEqual(["http://127.0.0.1:9999/v1", "http://127.0.0.1:9999"]);
	expect((await add({ baseUrl: "http://127.0.0.1:9999" })).status).toBe(409);
	expect((await add({ baseUrl: "https://down.example/v1" })).status).toBe(502);
	for (const baseUrl of ["file:///etc/passwd", "https://me:pw@x.example/v1", "http://"])
		expect((await add({ baseUrl })).status, baseUrl).toBe(400);
	// A key would cross the internet readable. In a home network it is allowed.
	expect((await add({ baseUrl: "http://far.example", key: "k" })).status).toBe(400);
	const near = await add({ baseUrl: "http://192.168.1.5:8000", key: "k" });
	expect(await near.json()).toMatchObject({ id: "my-box-2", local: false, hasKey: true });
	expect((await call("/api/models/providers/my-box", { method: "DELETE" })).status).toBe(200);
	addKnown(hub);
	expect((await call("/api/models/providers/openai", { method: "DELETE" })).status).toBe(409);
});

test("health: down, wrong key and busy are different things, and one check runs at a time", async () => {
	const { hub } = testHub();
	const cloud = () => providers(hub).find((one) => one.id === "cloud")!;
	let asked = 0;
	const fail = (code: "auth" | "unreachable" | "rate_limit") =>
		lists(hub, async () => {
			asked++;
			throw new ProviderError(code, `Said ${code}.`);
		});
	fail("unreachable");
	await Promise.all([check(hub, "cloud"), check(hub, "cloud")]);
	expect(asked).toBe(1);
	expect(cloud()).toMatchObject({ health: "down", healthNote: "Said unreachable." });
	await check(hub, "home");
	expect(providers(hub).find((one) => one.id === "home")?.healthNote).toBe("Not running.");
	noticed(hub, "cloud");
	expect(cloud()).toMatchObject({ health: "ok", healthNote: null });
	fail("rate_limit");
	await check(hub, "cloud");
	expect(cloud().health).toBe("ok");
	fail("auth");
	noticed(hub, "cloud", "auth");
	await vi.waitFor(() => expect(cloud().health).toBe("bad_key"));
});

test("an answer about an old key is thrown away", async () => {
	const { hub } = testHub();
	let answer = () => {};
	lists(hub, () => new Promise((_, no) => (answer = () => no(new ProviderError("auth", "No.")))));
	const checking = check(hub, "cloud");
	hub.db.run(
		"UPDATE providers SET key_sealed = ? WHERE id = 'cloud'",
		hub.secrets.seal("new", "provider:cloud"),
	);
	answer();
	await checking;
	expect(providers(hub).find((one) => one.id === "cloud")?.health).toBe("unknown");
});

test("the engine's row is left alone", async () => {
	const { hub } = testHub();
	hub.db.run(
		"INSERT INTO providers (id, name, protocol, base_url, local, needs_key) VALUES ('engine', 'Engine', 'openai', 'engine:', 1, 0)",
	);
	addModel(hub, "engine/mine");
	await check(hub, "engine");
	noticed(hub, "engine", "unreachable");
	expect(providers(hub).find((one) => one.id === "engine")?.health).toBe("unknown");
	expect(get(hub, "engine/mine")).toBeDefined();
});

test("a peer saving a model again keeps what a person changed", async () => {
	const { hub, call } = await testApp();
	addModel(hub, "home/mine");
	await call("/api/models/entry/home/mine", { method: "PATCH", json: { context: 4096 } });
	const { local: _, ...model } = get(hub, "home/mine")!;
	saveModel(hub, { ...model, context: 50_000, label: "New name" });
	expect(get(hub, "home/mine")).toMatchObject({ context: 4096, label: "New name" });
});

/** Real servers on this test's own ports, reached through the usual ones. */
async function machine(
	answers: Record<number, (path: string) => { type: string; body: string; status?: number }>,
) {
	const real = new Map<number, number>();
	for (const [port, answer] of Object.entries(answers)) {
		const server = createServer((request, response) => {
			const { type, body, status = 200 } = answer(request.url!);
			response.writeHead(status, { "content-type": type }).end(body);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		onTestFinished(() => void server.close());
		real.set(Number(port), (server.address() as AddressInfo).port);
	}
	const { fetch } = globalThis;
	vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
		const to = new URL(url);
		if (to.hostname !== "127.0.0.1") throw new TypeError("No network in tests.");
		const port = real.get(Number(to.port));
		if (!port) throw new TypeError("fetch failed");
		to.port = String(port);
		return fetch(to, init);
	});
}
const json = (value: unknown) => () => ({ type: "application/json", body: JSON.stringify(value) });

test("finds the servers on this machine, and leaves other programs alone", async () => {
	const { hub, call } = await testApp();
	await machine({
		11434: json({ object: "list", data: null }),
		8080: () => ({ type: "text/html", body: "<h1>My website</h1>" }),
		8000: json({ object: "list", data: [{ id: "x", owned_by: "someone" }] }),
	});
	lists(hub, [{ name: "small-3b" }]);
	const look = async () => (await call("/api/models/look", { method: "POST" })).json();
	await look();
	const found = () =>
		providers(hub).flatMap((one) =>
			/^(cloud|home)$/.test(one.id) ? [] : [[one.id, one.name, one.local, one.health]],
		);
	expect(found()).toEqual([
		["ollama", "Ollama", true, "ok"],
		["local-8000", "Server on port 8000", true, "ok"],
	]);
	expect(get(hub, "ollama/small-3b")).toMatchObject({ enabled: true, local: true });
	await look();
	expect(found()).toHaveLength(2);
	// Running, so it would come straight back.
	expect((await call("/api/models/providers/ollama", { method: "DELETE" })).status).toBe(409);
});

test("a llama.cpp that still reads its model is in the list, and its model as soon as it is there", async () => {
	const { hub, call } = await testApp();
	let loading = true;
	await machine({
		8080: () =>
			loading
				? {
						status: 503,
						type: "application/json",
						body: '{"error":{"message":"Loading model","type":"unavailable_error","code":503}}',
					}
				: json({ object: "list", data: [{ id: "tiny.gguf", owned_by: "llamacpp" }] })(),
	});
	hub.adapters.openai = openai;
	const server = () => providers(hub).find((one) => one.id === "llama-cpp");
	await call("/api/models/look", { method: "POST" });
	expect(server()).toMatchObject({ name: "llama.cpp", local: true, health: "loading", healthNote: null });
	loading = false;
	await expect.poll(() => server()?.health, { timeout: 5000 }).toBe("ok");
	expect(get(hub, "llama-cpp/tiny.gguf")).toMatchObject({ enabled: true, local: true });
});
