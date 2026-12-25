// The real hub with a fake provider and a little to look at, for browser tests: node test/browser/server.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { app } from "../../src/server/app.ts";
import { signInPath } from "../../src/server/guard.ts";
import { openHub } from "../../src/server/hub.ts";
import { fake } from "../server/fake.ts";
import { seed } from "./seed.ts";

// A key to offer on the first page. It is never used: the providers here are pretend.
process.env.OPENAI_API_KEY = "pretend-key-for-the-browser-tests";
const port = Number(process.env.PORT ?? 4190);
const { adapter } = fake();
const hub = openHub({
	memory: true,
	home: mkdtempSync(join(tmpdir(), "roundhouse-browser-")),
	adapters: { openai: adapter, anthropic: adapter },
});
seed(hub);
const root = app(hub);
serve({
	port,
	hostname: "127.0.0.1",
	// Each visit to /test-sign-in is a browser of its own. Signed in right here: only the newest link works,
	// so two browsers starting at once would spoil each other's.
	fetch: (request) =>
		new URL(request.url).pathname === "/test-sign-in"
			? root.fetch(new Request(`http://127.0.0.1:${port}${signInPath(hub)}`, { headers: request.headers }))
			: root.fetch(request),
});
