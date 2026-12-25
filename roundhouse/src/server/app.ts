import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { api } from "./api/index.ts";
import { gateway } from "./gateway/index.ts";
import { signedIn, signIn, thisMachineOnly } from "./guard.ts";
import type { Hub } from "./hub.ts";
import { mcp } from "./mcp/index.ts";

const dist = join(import.meta.dirname, "../../dist");

export function app(hub: Hub) {
	const root = new Hono()
		.use(thisMachineOnly)
		.use(
			secureHeaders({
				contentSecurityPolicy: {
					defaultSrc: ["'self'"],
					imgSrc: ["'self'", "data:", "blob:"],
					styleSrc: ["'self'", "'unsafe-inline'"],
					frameAncestors: ["'none'"],
					// The default doesn't stand in for these.
					baseUri: ["'none'"],
					formAction: ["'self'"],
					objectSrc: ["'none'"],
				},
			}),
		)
		.get("/in", (c) => signIn(c, hub))
		.use("/api/*", signedIn(hub))
		.route("/api", api(hub))
		// For other programs, by their own keys. The page's cookie means nothing there.
		.route("/v1", gateway(hub))
		.route("/mcp", mcp(hub));
	root.notFound((c) => c.json({ error: "Not found" }, 404));
	root.onError((error, c) => {
		console.error(error);
		return c.json({ error: "Something went wrong in the hub. The details are in its terminal." }, 500);
	});
	if (existsSync(dist)) {
		root.use("*", serveStatic({ root: dist }));
		root.get("*", serveStatic({ path: join(dist, "index.html") }));
	}
	return root;
}
