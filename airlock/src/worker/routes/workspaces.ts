import { type Context, Hono } from "hono";
import {
	deleteWorkspaceInput,
	type Invite,
	inviteInput,
	type NewInvite,
	ownerInput,
	roleInput,
} from "../../shared/members";
import { type Member, type Role, workspaceInput } from "../../shared/schemas";
import { record, recording } from "../activity";
import { cancelBilling, moveInvoices, planOf } from "../billing";
import { newId } from "../crypto";
import { background, canSend, limitInvites, sendInvite, sendMembership } from "../email";
import { download, WORKSPACE, writeOperations } from "../export";
import { forgetGates } from "../forget";
import { gateOf } from "../gate/stub";
import { type AppEnv, body, fail } from "../http";
import { createInvite, dropInvitesBy } from "../invites";
import { dropAgentsBy, endAgents } from "../mcp/tokens";
import { adminOnly, inWorkspace, ownerOnly, signedIn } from "../session";
import { activity } from "./activity";
import { billing } from "./billing";
import { dropAlertsOf } from "./gate/alerts";
import { dropDevicesOf } from "./gate/devices";
import { gate } from "./gate/index";

const MAX_OWNED = 20;

export const workspaces = new Hono<AppEnv>();
workspaces.use(signedIn);
workspaces.use("/:workspaceId/*", inWorkspace);
workspaces.route("/:workspaceId/activity", activity);
workspaces.route("/:workspaceId/billing", billing);
workspaces.route("/:workspaceId/gate", gate);

workspaces.post("/", async (c) => {
	const { name } = await body(c, workspaceInput);
	const owned = await c.env.DB.prepare(
		"SELECT COUNT(*) AS count FROM members WHERE user_id = ? AND role = 'owner'",
	)
		.bind(c.var.user.id)
		.first<number>("count");
	if ((owned ?? 0) >= MAX_OWNED) return fail(409, `You can own at most ${MAX_OWNED} workspaces`);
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
		recording(c, "workspace.created", {}, { workspaceId: id }),
	]);
	return c.json({ id }, 201);
});

workspaces.patch("/:workspaceId/settings", adminOnly, async (c) => {
	const { name } = await body(c, workspaceInput);
	const old = await c.env.DB.prepare("SELECT name FROM workspaces WHERE id = ?")
		.bind(c.var.workspaceId)
		.first<string>("name");
	await c.env.DB.prepare("UPDATE workspaces SET name = ? WHERE id = ?")
		.bind(name, c.var.workspaceId)
		.run();
	if (old !== null && old !== name) await record(c, "workspace.renamed", { from: old, to: name });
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
	const plan = await planOf(c.env.DB, c.var.workspaceId);
	return c.json({ members: results, plan: plan.id });
});

/** The other member in the path. */
async function target(c: Context<AppEnv>) {
	const member = await c.env.DB.prepare(
		`SELECT members.user_id AS id, members.role, users.email FROM members
		 JOIN users ON users.id = members.user_id
		 WHERE members.workspace_id = ? AND members.user_id = ?`,
	)
		.bind(c.var.workspaceId, c.req.param("userId") ?? "")
		.first<{ id: string; role: Role; email: string }>();
	return member ?? fail(404, "That person isn't in this workspace");
}

workspaces.patch("/:workspaceId/members/:userId", ownerOnly, async (c) => {
	const { role } = await body(c, roleInput);
	const member = await target(c);
	if (member.role === "owner") return fail(400, "Hand ownership to someone else first");
	const db = c.env.DB;
	const [, , agents] = await db.batch<{ id: string }>([
		db
			.prepare(
				"UPDATE members SET role = ? WHERE workspace_id = ? AND user_id = ? AND role != 'owner'",
			)
			.bind(role, c.var.workspaceId, member.id),
		dropInvitesBy(db, c.var.workspaceId, member.id),
		dropAgentsBy(db, c.var.workspaceId, member.id),
	]);
	await endAgents(db, c.var.workspaceId, agents?.results.map(({ id }) => id) ?? []);
	if (role !== member.role) {
		await record(c, "member.role", { userId: member.id, role });
		background(sendMembership(c, member.email, role));
	}
	return c.json({ ok: true });
});

/** Removes someone, or lets a person leave. Admins can only remove members. */
workspaces.delete("/:workspaceId/members/:userId", async (c) => {
	const leaving = c.req.param("userId") === c.var.user.id;
	if (!leaving && c.var.role === "member") return fail(403, "Only admins can do that");
	const member = await target(c);
	if (!leaving && c.var.role === "admin" && member.role !== "member") {
		return fail(403, "Only the owner can remove an admin");
	}
	if (member.role === "owner") return fail(400, "Hand ownership to someone else first");
	const db = c.env.DB;
	// The role is checked again, in case it changed since it was read.
	const [removed, , agents] = await db.batch<{ id: string }>([
		db
			.prepare("DELETE FROM members WHERE workspace_id = ? AND user_id = ? AND role = ?")
			.bind(c.var.workspaceId, member.id, member.role),
		dropInvitesBy(db, c.var.workspaceId, member.id),
		dropAgentsBy(db, c.var.workspaceId, member.id),
		dropDevicesOf(db, c.var.workspaceId, member.id),
		dropAlertsOf(db, c.var.workspaceId, member.id),
	]);
	if (!removed?.meta.changes) return fail(409, "That person's role just changed. Try again.");
	await endAgents(db, c.var.workspaceId, agents?.results.map(({ id }) => id) ?? []);
	background(gateOf(c.var.workspaceId).dropPerson(member.id));
	if (leaving) await record(c, "member.left", {});
	else {
		await record(c, "member.removed", { userId: member.id });
		background(sendMembership(c, member.email, "removed"));
	}
	return c.json({ ok: true });
});

/** Hands ownership to another member. The old owner becomes an admin, so there is always exactly one. */
workspaces.put("/:workspaceId/owner", ownerOnly, async (c) => {
	const { userId } = await body(c, ownerInput);
	if (userId === c.var.user.id) return fail(400, "You already own this workspace");
	const { meta } = await c.env.DB.prepare(
		`UPDATE members SET role = CASE user_id WHEN ?1 THEN 'owner' ELSE 'admin' END
		 WHERE workspace_id = ?2 AND user_id IN (?1, ?3)
		 AND EXISTS (SELECT 1 FROM members WHERE workspace_id = ?2 AND user_id = ?1)
		 AND EXISTS (SELECT 1 FROM members WHERE workspace_id = ?2 AND user_id = ?3 AND role = 'owner')`,
	)
		.bind(userId, c.var.workspaceId, c.var.user.id)
		.run();
	if (!meta.changes) return fail(404, "That person isn't in this workspace");
	await record(c, "workspace.owner", { userId });
	const owner = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?")
		.bind(userId)
		.first<string>("email");
	if (owner) {
		background(moveInvoices(c.env, userId, c.var.user.email, owner));
		background(sendMembership(c, owner, "owner"));
	}
	return c.json({ ok: true });
});

/** Everything of the workspace goes with it: through the tables' foreign keys, and its Gate. */
workspaces.delete("/:workspaceId", ownerOnly, async (c) => {
	const { name } = await body(c, deleteWorkspaceInput);
	const actual = await c.env.DB.prepare("SELECT name FROM workspaces WHERE id = ?")
		.bind(c.var.workspaceId)
		.first<string>("name");
	if (actual !== name.trim()) return fail(400, "That isn't the workspace's name");
	await cancelBilling(c, c.var.workspaceId);
	await c.env.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(c.var.workspaceId).run();
	await forgetGates(c.env, c.var.user.id, { deleted: [c.var.workspaceId], left: [] });
	return c.json({ ok: true });
});

/** The id is the token's hash, so the list can't be used to join. */
workspaces.get("/:workspaceId/invites", adminOnly, async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT invites.id, invites.role, invites.single_use AS singleUse, users.name AS createdBy, invites.email,
		 invites.expires_at AS expiresAt FROM invites JOIN users ON users.id = invites.created_by
		 WHERE invites.workspace_id = ? AND invites.expires_at > ? ORDER BY invites.expires_at DESC`,
	)
		.bind(c.var.workspaceId, Date.now())
		.all<Invite>();
	return c.json({ invites: results.map((i) => ({ ...i, singleUse: Boolean(i.singleUse) })) });
});

/** The token is shown once; share it as /join/<token>. It works for anyone who has it, for 7 days. */
workspaces.post("/:workspaceId/invites", adminOnly, async (c) => {
	const { role, singleUse, email } = await body(c, inviteInput);
	if (role === "admin" && c.var.role !== "owner") {
		return fail(403, "Only the owner can invite admins");
	}
	if (email) await limitInvites(c, email);
	const token = await createInvite(c.env.DB, {
		workspaceId: c.var.workspaceId,
		createdBy: c.var.user.id,
		role,
		singleUse,
		email,
	});
	const emailed = !!email && canSend(c.env);
	await record(c, "invite.created", emailed ? { role, emailed } : { role });
	if (email) await sendInvite(c, email, token);
	return c.json<NewInvite>({ token, emailed }, 201);
});

workspaces.delete("/:workspaceId/invites/:inviteId", adminOnly, async (c) => {
	const invite = await c.env.DB.prepare(
		"DELETE FROM invites WHERE id = ? AND workspace_id = ? RETURNING role",
	)
		.bind(c.req.param("inviteId"), c.var.workspaceId)
		.first<{ role: Role }>();
	if (!invite) return fail(404, "That invite is gone already");
	await record(c, "invite.revoked", invite);
	return c.json({ ok: true });
});

workspaces.get("/:workspaceId/export", ownerOnly, (c) =>
	download(c, WORKSPACE, c.var.workspaceId, writeOperations(c.var.workspaceId)),
);
