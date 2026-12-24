import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./http";
import { account } from "./routes/account";
import { auth } from "./routes/auth";
import { join } from "./routes/join";
import { recovery } from "./routes/recovery";
import { workspaces } from "./routes/workspaces";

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
app.use(csrf());
app.route("/account", account);
app.route("/auth", auth);
app.route("/auth", recovery);
app.route("/join", join);
app.route("/workspaces", workspaces);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((error, c) => {
	if (error instanceof HTTPException) {
		return c.json({ error: error.message || "That request isn't allowed" }, error.status);
	}
	console.error(JSON.stringify({ message: error.message, path: c.req.path, stack: error.stack }));
	return c.json({ error: "Something went wrong" }, 500);
});

export default app;
