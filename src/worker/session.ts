import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Role, User } from "../shared/schemas";
import { hashToken, newToken } from "./crypto";
import { type AppEnv, fail } from "./http";

const COOKIE = "session";
const LIFETIME = 30 * 24 * 60 * 60;
/** How stale "last seen" may get, so that not every request writes. */
const SEEN_EVERY = 60 * 60 * 1000;

export async function startSession(c: Context<AppEnv>, userId: string) {
	const token = newToken();
	const now = Date.now();
	const userAgent = (c.req.header("user-agent") ?? "").slice(0, 300);
	await c.env.DB.batch([
		c.env.DB.prepare(
			`INSERT INTO sessions (id, user_id, expires_at, user_agent, created_at, last_seen_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		).bind(await hashToken(token), userId, now + LIFETIME * 1000, userAgent, now, now),
		personSeen(c, userId, now),
	]);
	setCookie(c, COOKIE, token, {
		httpOnly: true,
		secure: new URL(c.req.url).protocol === "https:",
		sameSite: "Lax",
		path: "/",
		maxAge: LIFETIME,
	});
}

const personSeen = (c: Context<AppEnv>, userId: string, now: number) =>
	c.env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(now, userId);

export async function endSession(c: Context<AppEnv>) {
	const token = getCookie(c, COOKIE);
	if (token) {
		await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?")
			.bind(await hashToken(token))
			.run();
	}
	clearSessionCookie(c);
}

export const clearSessionCookie = (c: Context<AppEnv>) => deleteCookie(c, COOKIE, { path: "/" });

/** Lets only signed-in people through, and sets `user` and `sessionId`. */
export const signedIn = createMiddleware<AppEnv>(async (c, next) => {
	const token = getCookie(c, COOKIE);
	const sessionId = token ? await hashToken(token) : "";
	const now = Date.now();
	const row =
		token &&
		(await c.env.DB.prepare(
			`SELECT users.id, users.email, users.name, sessions.last_seen_at FROM sessions
			 JOIN users ON users.id = sessions.user_id
			 WHERE sessions.id = ? AND sessions.expires_at > ? AND users.suspended_at IS NULL`,
		)
			.bind(sessionId, now)
			.first<User & { last_seen_at: number }>());
	if (!row) return fail(401, "Sign in first");
	const { last_seen_at, ...user } = row;
	if (last_seen_at < now - SEEN_EVERY) {
		await c.env.DB.batch([
			c.env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").bind(now, sessionId),
			personSeen(c, user.id, now),
		]);
	}
	c.set("user", user);
	c.set("sessionId", sessionId);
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
