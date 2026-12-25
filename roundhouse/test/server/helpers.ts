import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { app } from "../../src/server/app.ts";
import { signInPath } from "../../src/server/guard.ts";
import { type Hub, openHub } from "../../src/server/hub.ts";
import { saveModel } from "../../src/server/providers/models.ts";
import { removeFolder } from "../../src/server/remove.ts";
import type { RunEvent } from "../../src/shared/llm.ts";
import type { Model } from "../../src/shared/model.ts";
import { fake } from "./fake.ts";

/** A hub of its own, in memory, with a fake cloud and a fake local provider. Closed when the test ends. */
export function testHub(
	options: { script?: Parameters<typeof fake>[0]; workers?: Hub["workers"]; now?: () => Date } = {},
) {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-"));
	const { adapter, calls } = fake(options.script);
	const hub = openHub({
		memory: true,
		home,
		adapters: { openai: adapter, anthropic: adapter },
		workers: options.workers,
		now: options.now,
		random: () => 0.5,
	});
	onTestFinished(async () => {
		await hub.close();
		await removeFolder(home);
	});
	const provider = (id: string, local: number) =>
		hub.db.run(
			"INSERT INTO providers (id, name, protocol, base_url, local, needs_key) VALUES (?, ?, 'openai', 'http://127.0.0.1:1', ?, 0)",
			id,
			id,
			local,
		);
	provider("cloud", 0);
	provider("home", 1);
	return { hub, calls };
}

export const addModel = (hub: ReturnType<typeof testHub>["hub"], id: string, more: Partial<Model> = {}) =>
	saveModel(hub, {
		id,
		provider: id.split("/")[0]!,
		name: id.split("/")[1]!,
		label: id,
		context: 100_000,
		maxOutput: 8000,
		images: false,
		tools: true,
		thinking: false,
		price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
		tier: 2,
		enabled: true,
		edited: false,
		...more,
	});

/** The app with a signed-in browser: `call("/api/models")`, `call("/api/x", { method, json })`. */
export async function testApp(options: Parameters<typeof testHub>[0] = {}) {
	const { hub, calls } = testHub(options);
	const server = app(hub);
	const at = (path: string) => `http://127.0.0.1:4100${path}`;
	const host = { host: "127.0.0.1:4100" };
	const signed = await server.request(at(signInPath(hub)), { headers: host });
	const cookie = signed.headers.get("set-cookie")!.split(";")[0]!;
	const call = (
		path: string,
		init: { method?: string; json?: unknown; headers?: Record<string, string> } = {},
	) =>
		server.request(at(path), {
			method: init.method ?? (init.json === undefined ? "GET" : "POST"),
			headers: {
				...host,
				cookie,
				...(init.json === undefined ? {} : { "content-type": "application/json" }),
				...init.headers,
			},
			body: init.json === undefined ? undefined : JSON.stringify(init.json),
		});
	return { hub, calls, server, call };
}

export async function collect(events: AsyncIterable<RunEvent>) {
	const all: RunEvent[] = [];
	for await (const event of events) all.push(event);
	return {
		all,
		text: all.map((event) => (event.type === "text" ? event.text : "")).join(""),
		last: all.at(-1)!,
	};
}
export const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });

/** Milliseconds of processor time that this process takes for `work`: unlike the clock, not longer on a busy machine. */
export function busy(work: () => unknown): number {
	const before = process.cpuUsage();
	work();
	const { user, system } = process.cpuUsage(before);
	return (user + system) / 1000;
}
