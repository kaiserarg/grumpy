// The real hub with a fake provider and a little to look at, for browser tests: node test/browser/server.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { app } from "../../src/server/app.ts";
import { signInPath } from "../../src/server/guard.ts";
import { openHub } from "../../src/server/hub.ts";
import { fake } from "../server/fake.ts";
import { seedMemory } from "./memory.ts";
import { seed } from "./seed.ts";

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
	fetch: async (request) => {
		const { pathname } = new URL(request.url);
		// Each visit to /test-sign-in is a browser of its own. Signed in right here: only the newest link works,
		// so two browsers starting at once would spoil each other's.
		if (pathname === "/test-sign-in") {
			const link = `http://127.0.0.1:${port}${signInPath(hub)}`;
			return root.fetch(new Request(link, { headers: request.headers }));
		}
		// Answers when the sample project for the Memory page is there. Making it takes seconds.
		if (pathname === "/test-ready") {
			await remembered;
			return new Response("ready");
		}
		return root.fetch(request);
	},
});
const remembered = seedMemory(hub);
