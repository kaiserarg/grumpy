// The real hub with a fake provider and a little to look at, for browser tests: node test/browser/server.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { app } from "../../src/server/app.ts";
import { signInPath } from "../../src/server/guard.ts";
import { openHub } from "../../src/server/hub.ts";
import { hash } from "../../src/server/secrets.ts";
import { fake } from "../server/fake.ts";
import { makeSample, ownMemory } from "./memory.ts";
import { seed } from "./seed.ts";
import { page, seedView } from "./seed-views.ts";

// A key to offer on the first page. It is never used: the providers here are pretend.
// The memory of the sample project, not of whoever runs this.
process.env.CROSSTIE_HOME = mkdtempSync(join(tmpdir(), "roundhouse-memory-"));
process.env.OPENAI_API_KEY = "pretend-key-for-the-browser-tests";
const port = Number(process.env.PORT ?? 4190);

const sample = await makeSample();

/** A hub of its own, so tests that run side by side don't see what the others did. */
async function open() {
	const { adapter } = fake(page);
	const hub = openHub({
		memory: true,
		home: mkdtempSync(join(tmpdir(), "roundhouse-browser-")),
		adapters: { openai: adapter, anthropic: adapter },
	});
	seed(hub, sample);
	seedView(hub, await ownMemory(sample, join(hub.home, "timetable")));
	return { hub, fetch: app(hub).fetch };
}
const hubs = [await open()];

const server = serve({
	port,
	hostname: "127.0.0.1",
	// Each visit to /test-sign-in is a browser of its own, with a hub of its own.
	async fetch(request) {
		if (new URL(request.url).pathname === "/test-sign-in") {
			const { hub } = hubs[hubs.push(await open()) - 1]!;
			return new Response(null, {
				status: 302,
				headers: {
					location: `http://127.0.0.1:${port}${signInPath(hub)}`,
					"set-cookie": `test-hub=${hubs.length - 1}; Path=/`,
				},
			});
		}
		const key = /^Bearer (.+)/.exec(request.headers.get("authorization") ?? "")?.[1];
		if (key) {
			// An app has no cookie. Its key says which hub it is for.
			const its = hubs.find(({ hub }) => hub.db.get("SELECT 1 FROM apps WHERE key_hash = ?", hash(key)));
			return (its ?? hubs[0]!).fetch(request);
		}
		const index = /test-hub=(\d+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? 0;
		const mine = hubs[Number(index)] ?? hubs[0]!;
		// Someone who was never asked about the logs of their other tools.
		if (new URL(request.url).pathname === "/test-no-logs") {
			mine.hub.db.run("DELETE FROM ledger WHERE source <> 'hub'");
			mine.hub.db.set("logs", {});
			return new Response("ready");
		}
		return mine.fetch(request);
	},
});
// Node closes a quiet connection after 5 seconds, sometimes just as a test asks for something on it: ECONNRESET.
if ("keepAliveTimeout" in server) server.keepAliveTimeout = 10 * 60_000;
