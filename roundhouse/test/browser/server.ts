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

const port = Number(process.env.PORT ?? 4190);

/** A hub of its own, so tests that run side by side don't see what the others did. */
function open() {
	const { adapter } = fake();
	const hub = openHub({
		memory: true,
		home: mkdtempSync(join(tmpdir(), "roundhouse-browser-")),
		adapters: { openai: adapter, anthropic: adapter },
	});
	seed(hub);
	return { hub, fetch: app(hub).fetch };
}
const hubs = [open()];

serve({
	port,
	hostname: "127.0.0.1",
	// Each visit to /test-sign-in is a browser of its own, with a hub of its own.
	fetch(request) {
		if (new URL(request.url).pathname === "/test-sign-in") {
			const { hub } = hubs[hubs.push(open()) - 1]!;
			return new Response(null, {
				status: 302,
				headers: {
					location: `http://127.0.0.1:${port}${signInPath(hub)}`,
					"set-cookie": `test-hub=${hubs.length - 1}; Path=/`,
				},
			});
		}
		const index = /test-hub=(\d+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? 0;
		return (hubs[Number(index)] ?? hubs[0]!).fetch(request);
	},
});
