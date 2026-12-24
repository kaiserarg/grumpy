import { Hono } from "hono";
import { inviteInput, type Member, workspaceInput } from "../../shared/schemas";
import { hashToken, newId, newToken } from "../crypto";
import { type AppEnv, body, fail } from "../http";
import { adminOnly, inWorkspace, signedIn } from "../session";
import { activity } from "./activity";

const INVITE_LIFETIME = 7 * 24 * 60 * 60 * 1000;

export const workspaces = new Hono<AppEnv>();
workspaces.use(signedIn);
workspaces.use("/:workspaceId/*", inWorkspace);
workspaces.route("/:workspaceId/activity", activity);

workspaces.post("/", async (c) => {
	const { name } = await body(c, workspaceInput);
	const id = newId();
	const now = Date.now();
	await c.env.DB.batch([
		c.env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").bind(
			id,
			name,
			now,
		),
		c.env.DB.prepare(
			"INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
		).bind(id, c.var.user.id, now),
	]);
	return c.json({ id }, 201);
});

workspaces.patch("/:workspaceId/settings", adminOnly, async (c) => {
	const { name } = await body(c, workspaceInput);
	await c.env.DB.prepare("UPDATE workspaces SET name = ? WHERE id = ?")
		.bind(name, c.var.workspaceId)
		.run();
	return c.json({ ok: true });
});

workspaces.get("/:workspaceId/members", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT users.id, users.name, users.email, members.role FROM members
		 JOIN users ON users.id = members.user_id
		 WHERE members.workspace_id = ? ORDER BY members.created_at`,
	)
		.bind(c.var.workspaceId)
		.all<Member>();
	return c.json({ members: results });
});

workspaces.delete("/:workspaceId/members/:userId", async (c) => {
	const userId = c.req.param("userId");
	if (userId !== c.var.user.id && c.var.role === "member") {
		return fail(403, "Only admins can do that");
	}
	const { meta } = await c.env.DB.prepare(
		"DELETE FROM members WHERE workspace_id = ? AND user_id = ? AND role != 'owner'",
	)
		.bind(c.var.workspaceId, userId)
		.run();
	if (!meta.changes) return fail(400, "That person can't be removed");
	return c.json({ ok: true });
});

/** The token is shown once; share it as /join/<token>. It works for anyone who has it, for 7 days. */
workspaces.post("/:workspaceId/invites", adminOnly, async (c) => {
	const { role } = await body(c, inviteInput);
	const token = newToken();
	await c.env.DB.prepare(
		"INSERT INTO invites (id, workspace_id, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?)",
	)
		.bind(
			await hashToken(token),
			c.var.workspaceId,
			role,
			c.var.user.id,
			Date.now() + INVITE_LIFETIME,
		)
		.run();
	return c.json({ token }, 201);
});
