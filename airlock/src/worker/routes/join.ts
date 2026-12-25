import { Hono } from "hono";
import type { Role } from "../../shared/schemas";
import { record } from "../activity";
import { hashToken } from "../crypto";
import { type AppEnv, fail } from "../http";
import { FULL, redeemInvite } from "../invites";
import { signedIn } from "../session";

const EXPIRED = "That invite has expired or was already used";

type Invite = { workspace_id: string; name: string; role: Role };

const find = async (db: D1Database, token: string) =>
	(await db
		.prepare(
			`SELECT invites.workspace_id, invites.role, workspaces.name FROM invites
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
	const { workspace_id: workspaceId, role } = await find(db, token);
	const [joined] = await db.batch(
		redeemInvite(db, await hashToken(token), c.var.user.id, Date.now()),
	);
	if (joined?.meta.changes) {
		await record(c, "member.joined", { role }, { workspaceId });
		return c.json({ workspaceId });
	}
	// Already a member, someone else used the invite up since it was found, or there is no room.
	const member = await db
		.prepare("SELECT 1 FROM members WHERE workspace_id = ? AND user_id = ?")
		.bind(workspaceId, c.var.user.id)
		.first();
	if (!member) {
		await find(db, token);
		return fail(409, FULL);
	}
	return c.json({ workspaceId });
});
