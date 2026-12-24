import { Hono } from "hono";
import { hashToken } from "../crypto";
import { type AppEnv, fail } from "../http";
import { signedIn } from "../session";

type Invite = { workspace_id: string; name: string; role: string };

const find = async (db: D1Database, token: string) =>
	(await db
		.prepare(
			`SELECT invites.workspace_id, invites.role, workspaces.name FROM invites
			 JOIN workspaces ON workspaces.id = invites.workspace_id
			 WHERE invites.id = ? AND invites.expires_at > ?`,
		)
		.bind(await hashToken(token), Date.now())
		.first<Invite>()) ?? fail(404, "That invite has expired");

export const join = new Hono<AppEnv>();

join.get("/:token", async (c) => {
	const { name } = await find(c.env.DB, c.req.param("token"));
	return c.json({ workspace: name });
});

join.post("/:token", signedIn, async (c) => {
	const invite = await find(c.env.DB, c.req.param("token"));
	await c.env.DB.prepare(
		`INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT DO NOTHING`,
	)
		.bind(invite.workspace_id, c.var.user.id, invite.role, Date.now())
		.run();
	return c.json({ workspaceId: invite.workspace_id });
});
