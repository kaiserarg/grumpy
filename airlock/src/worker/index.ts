import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import { refuseAgents } from "./gate/refuse-agents";
import type { AppEnv, Settings } from "./http";
import { reportError } from "./problems";
import { account } from "./routes/account";
import { admin } from "./routes/admin";
import { auth } from "./routes/auth";
import { connector } from "./routes/connector";
import { join } from "./routes/join";
import { problems } from "./routes/problems";
import { recovery } from "./routes/recovery";
import { webhook } from "./routes/stripe";
import { support } from "./routes/support";
import { workspaces } from "./routes/workspaces";
import { refuseLiveKey, StripeError } from "./stripe";

refuseLiveKey(env as Env & Settings);

const app = new Hono<AppEnv>().basePath("/api");

app.use(
	secureHeaders({
		contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
		strictTransportSecurity: "max-age=15552000",
		xFrameOptions: "DENY",
	}),
	async (c, next) => {
		await next();
		c.header("cache-control", "no-store");
	},
	bodyLimit({
		maxSize: 256 * 1024,
		onError: (c) => c.json({ error: "That is too much to send at once" }, 413),
	}),
);
// Before csrf, because Stripe calls it from outside. Its signature takes the place of that check.
app.route("/stripe", webhook);
// A program calls it, not a page. It proves itself with a code or a signature, never a cookie.
app.route("/connector", connector);
app.use(refuseAgents);
app.use(csrf());
app.route("/account", account);
app.route("/admin", admin);
app.route("/auth", auth);
app.route("/auth", recovery);
app.route("/join", join);
app.route("/problems", problems);
app.route("/support", support);
app.route("/workspaces", workspaces);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((error, c) => {
	if (error instanceof HTTPException) {
		return c.json({ error: error.message || "That request isn't allowed" }, error.status);
	}
	// The route's pattern, which has no ids or tokens in it.
	reportError(c.env.DB, `${c.req.method} ${routePath(c, -1)}`, error);
	if (error instanceof StripeError) {
		return c.json(
			{ error: "Stripe couldn't do that. Nothing changed. Try again in a minute." },
			502,
		);
	}
	return c.json({ error: "Something went wrong" }, 500);
});

export default app;
