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
const { adapter } = fake();
const hub = openHub({
	memory: true,
	home: mkdtempSync(join(tmpdir(), "roundhouse-browser-")),
	adapters: { openai: adapter, anthropic: adapter },
});
seed(hub);
const root = app(hub);

// The link works once and there is only ever one, so two tests signing in at the same moment have to take turns.
let turn: Promise<unknown> = Promise.resolve();
function signIn(request: Request) {
	const mine = turn.then(() => root.fetch(new Request(new URL(signInPath(hub), request.url), request)));
	turn = mine.catch(() => {});
	return mine;
}
serve({
	port,
	hostname: "127.0.0.1",
	// Each visit to /test-sign-in is a browser of its own.
	fetch: (request) =>
		new URL(request.url).pathname === "/test-sign-in" ? signIn(request) : root.fetch(request),
});
