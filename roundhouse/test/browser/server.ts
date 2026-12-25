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
		// Each visit to /test-sign-in is a browser of its own.
		if (pathname === "/test-sign-in") {
			return Response.redirect(`http://127.0.0.1:${port}${signInPath(hub)}`, 302);
		}
		// Answers when the sample project is there. It is a real repository, and that takes seconds to make.
		if (pathname === "/test-ready") {
			await remembered;
			return new Response("ready");
		}
		return root.fetch(request);
	},
});
const remembered = seedMemory(hub);
