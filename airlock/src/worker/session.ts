import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { Role, User } from "../shared/schemas";
import { hashToken, newToken } from "./crypto";
import { closeScreens } from "./gate/screens";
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
	writeCookie(c, token);
}

const personSeen = (c: Context<AppEnv>, userId: string, now: number) =>
	c.env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(now, userId);

export async function endSession(c: Context<AppEnv>) {
	const token = readCookie(c);
	if (token) {
		const personId = await c.env.DB.prepare("DELETE FROM sessions WHERE id = ? RETURNING user_id")
			.bind(await hashToken(token))
			.first<string>("user_id");
		if (personId) closeScreens(c.env.DB, personId);
	}
	clearSessionCookie(c);
}

export const clearSessionCookie = (c: Context<AppEnv>) =>
	deleteCookie(c, "session", {
		...(isHttps(c) ? { prefix: "host", secure: true } : {}),
		path: "/",
	});

/** Lets only signed-in people through, and sets `user` and `sessionId`. */
export const signedIn = createMiddleware<AppEnv>(async (c, next) => {
	const token = readCookie(c);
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
			c.env.DB.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?").bind(
				now,
				now + LIFETIME * 1000,
				sessionId,
			),
			personSeen(c, user.id, now),
		]);
		writeCookie(c, token);
	}
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		const { success } = await c.env.WRITE_LIMIT.limit({ key: user.id });
		if (!success) return fail(429, "Too many changes at once. Wait a minute and try again.");
	}
	c.set("user", user);
	c.set("sessionId", sessionId);
	await next();
});

/** Lets everyone through, and sets `user` when someone is signed in. */
export const maybeSignedIn = createMiddleware<AppEnv>(async (c, next) => {
	await signedIn(c, async () => {}).catch((error) => {
		if (!(error instanceof HTTPException && error.status === 401)) throw error;
	});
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
