import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Role, User } from "../shared/schemas";
import { hashToken, newToken } from "./crypto";
import { type AppEnv, fail } from "./http";

const DAY = 24 * 60 * 60;
/** A session ends when it isn't used for this long, in seconds. */
const LIFETIME = 30 * DAY;

/**
 * On https the cookie is `__Host-session`, which browsers only take from this exact host.
 * That prefix needs https, so on http://localhost it is `session`.
 */
const isHttps = (c: Context) => new URL(c.req.url).protocol === "https:";
const readCookie = (c: Context) => getCookie(c, "session", isHttps(c) ? "host" : undefined);
const writeCookie = (c: Context, token: string) =>
	setCookie(c, "session", token, {
		...(isHttps(c) ? { prefix: "host", secure: true } : {}),
		httpOnly: true,
		sameSite: "Lax",
		path: "/",
		maxAge: LIFETIME,
	});

export async function startSession(c: Context<AppEnv>, userId: string) {
	const token = newToken();
	await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
		.bind(await hashToken(token), userId, Date.now() + LIFETIME * 1000)
		.run();
	writeCookie(c, token);
}

export async function endSession(c: Context<AppEnv>) {
	const token = readCookie(c);
	if (token) {
		await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?")
			.bind(await hashToken(token))
			.run();
	}
	deleteCookie(c, "session", {
		...(isHttps(c) ? { prefix: "host", secure: true } : {}),
		path: "/",
	});
}

/** Lets only signed-in people through, and sets `user`. */
export const signedIn = createMiddleware<AppEnv>(async (c, next) => {
	const token = readCookie(c);
	const user =
		token &&
		(await c.env.DB.prepare(
			`SELECT users.id, users.email, users.name FROM sessions
			 JOIN users ON users.id = sessions.user_id
			 WHERE sessions.id = ? AND sessions.expires_at > ?`,
		)
			.bind(await hashToken(token), Date.now())
			.first<User>());
	if (!user) return fail(401, "Sign in first");
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		const { success } = await c.env.WRITE_LIMIT.limit({ key: user.id });
		if (!success) return fail(429, "Too many changes at once. Wait a minute and try again.");
	}
	c.set("user", user);
	await next();
});

/**
 * Lets only members of the workspace in the path (`:workspaceId`) through, and sets `workspaceId` and `role`.
 * Every query for workspace data must filter by `c.var.workspaceId`.
 */
export const inWorkspace = createMiddleware<AppEnv>(async (c, next) => {
	const workspaceId = c.req.param("workspaceId") ?? "";
	const row = await c.env.DB.prepare(
		"SELECT role FROM members WHERE workspace_id = ? AND user_id = ?",
	)
		.bind(workspaceId, c.var.user.id)
		.first<{ role: Role }>();
	if (!row) return fail(404, "Workspace not found");
	c.set("workspaceId", workspaceId);
	c.set("role", row.role);
	await next();
});

/** Use after `inWorkspace`: members get 403. */
export const adminOnly = createMiddleware<AppEnv>(async (c, next) => {
	if (c.var.role === "member") return fail(403, "Only admins can do that");
	await next();
});

/** Use after `inWorkspace`: everyone but the owner gets 403. */
export const ownerOnly = createMiddleware<AppEnv>(async (c, next) => {
	if (c.var.role !== "owner") return fail(403, "Only the owner can do that");
	await next();
});
