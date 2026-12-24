import { Hono } from "hono";
import { hashToken } from "../crypto";
import { type AppEnv, fail } from "../http";
import { redeemInvite } from "../invites";
import { signedIn } from "../session";

const EXPIRED = "That invite has expired or was already used";

type Invite = { workspace_id: string; name: string };

const find = async (db: D1Database, token: string) =>
	(await db
		.prepare(
			`SELECT invites.workspace_id, workspaces.name FROM invites
			 JOIN workspaces ON workspaces.id = invites.workspace_id
			 WHERE invites.id = ? AND invites.expires_at > ?`,
		)
		.bind(await hashToken(token), Date.now())
		.first<Invite>()) ?? fail(404, EXPIRED);

export const join = new Hono<AppEnv>();

join.get("/:token", async (c) => {
	const { name } = await find(c.env.DB, c.req.param("token"));
	return c.json({ workspace: name });
});

join.post("/:token", signedIn, async (c) => {
	const db = c.env.DB;
	const token = c.req.param("token");
	const { workspace_id: workspaceId } = await find(db, token);
	await db.batch(redeemInvite(db, await hashToken(token), c.var.user.id, Date.now()));
	// Someone else may have used the invite up since it was found.
	const member = await db
		.prepare("SELECT 1 FROM members WHERE workspace_id = ? AND user_id = ?")
		.bind(workspaceId, c.var.user.id)
		.first();
	if (!member) return fail(404, EXPIRED);
	return c.json({ workspaceId });
});
