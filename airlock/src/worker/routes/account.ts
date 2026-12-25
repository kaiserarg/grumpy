import { type Context, Hono } from "hono";
import {
	deleteAccountInput,
	deviceName,
	emailInput,
	passwordInput,
	profileInput,
	type Session,
} from "../../shared/account";
import { cancelBilling, moveInvoices } from "../billing";
import { confirmPassword } from "../confirm-password";
import { hashPassword } from "../crypto";
import { background, sendConfirmation, sendNotice } from "../email";
import { download, PERSON } from "../export";
import { forgetGates, forgetPerson, STRANDED } from "../forget";
import { closeScreens } from "../gate/screens";
import { type AppEnv, body, fail, refuseOwnEmail } from "../http";
import { endAgents } from "../mcp/tokens";
import { clearSessionCookie, signedIn } from "../session";
import { endHalfSignIns } from "../two-step";
import { twoStep } from "./two-step";

/** The signed-in person's own account. Every query filters by `c.var.user.id`. */
export const account = new Hono<AppEnv>();
account.use(signedIn);

account.route("/two-step", twoStep);

account.get("/export", (c) => download(c, PERSON, c.var.user.id));

account.patch("/", async (c) => {
	const { name } = await body(c, profileInput);
	await c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, c.var.user.id).run();
	return c.json({ ok: true });
});

account.put("/email", async (c) => {
	const { email, password } = await body(c, emailInput);
	await confirmPassword(c, password);
	const { meta } = await c.env.DB.prepare("UPDATE OR IGNORE users SET email = ? WHERE id = ?")
		.bind(email, c.var.user.id)
		.run();
	if (!meta.changes) return fail(409, "That email already has an account");
	const { id, email: old } = c.var.user;
	if (email !== old) {
		background(sendNotice(c, old, "email"));
		background(sendConfirmation(c, { id, email }));
		background(moveInvoices(c.env, id, old, email));
	}
	return c.json({ ok: true });
});

account.put("/password", async (c) => {
	const input = await body(c, passwordInput);
	await confirmPassword(c, input.current);
	refuseOwnEmail(input.password, c.var.user.email);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(
			await hashPassword(input.password),
			c.var.user.id,
		),
		endOtherSessions(c),
		endHalfSignIns(c.env.DB, c.var.user.id),
		c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset'").bind(
			c.var.user.id,
		),
	]);
	closeScreens(c.env.DB, c.var.user.id);
	background(sendNotice(c, c.var.user.email, "password"));
	return c.json({ ok: true });
});

const endOtherSessions = (c: Context<AppEnv>) =>
	c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(
		c.var.user.id,
		c.var.sessionId,
	);

account.get("/sessions", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT id, user_agent, created_at, last_seen_at FROM sessions
		 WHERE user_id = ? AND expires_at > ? ORDER BY id = ? DESC, last_seen_at DESC`,
	)
		.bind(c.var.user.id, Date.now(), c.var.sessionId)
		.all<{ id: string; user_agent: string; created_at: number; last_seen_at: number }>();
	const sessions: Session[] = results.map((row) => ({
		id: row.id,
		device: deviceName(row.user_agent),
		createdAt: row.created_at,
		lastSeenAt: row.last_seen_at,
		current: row.id === c.var.sessionId,
	}));
	return c.json({ sessions });
});

/** Signs out everywhere but here. */
account.delete("/sessions", async (c) => {
	await endOtherSessions(c).run();
	closeScreens(c.env.DB, c.var.user.id);
	return c.json({ ok: true });
});

account.delete("/sessions/:id", async (c) => {
	const { meta } = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id = ?")
		.bind(c.var.user.id, c.req.param("id"))
		.run();
	if (!meta.changes) return fail(404, "That device is already signed out");
	closeScreens(c.env.DB, c.var.user.id);
	return c.json({ ok: true });
});

/** Deletes the person, and the workspaces that nobody else is in. */
account.delete("/", async (c) => {
	const { password } = await body(c, deleteAccountInput);
	await confirmPassword(c, password);
	const db = c.env.DB;
	const userId = c.var.user.id;
	const { results: alone } = await db
		.prepare(
			`SELECT workspace_id AS id FROM members me WHERE user_id = ?1 AND NOT EXISTS (${STRANDED})
			 AND NOT EXISTS (SELECT 1 FROM members m
				WHERE m.workspace_id = me.workspace_id AND m.user_id != ?1)`,
		)
		.bind(userId)
		.all<{ id: string }>();
	// Also workspaces they left or were removed from: their name is still in the history there.
	const { results: all } = await db
		.prepare(
			`SELECT workspace_id AS id FROM members WHERE user_id = ?1
			 UNION SELECT workspace_id FROM activity WHERE user_id = ?1
			 UNION SELECT workspace_id FROM activity
				WHERE action = 'member.removed' AND details ->> 'userId' = ?1`,
		)
		.bind(userId)
		.all<{ id: string }>();
	const { results: agents } = await db
		.prepare("SELECT id, workspace_id FROM agent_tokens WHERE created_by = ?")
		.bind(userId)
		.all<{ id: string; workspace_id: string }>();
	for (const { id } of alone) await cancelBilling(c, id);
	// One transaction, and each step checks again, so someone joining meanwhile can't be stranded.
	const results = await db.batch<{ name: string }>([
		db.prepare(`${STRANDED} ORDER BY workspaces.name`).bind(userId),
		db
			.prepare(
				`DELETE FROM workspaces WHERE NOT EXISTS (${STRANDED})
				 AND id IN (SELECT workspace_id FROM members WHERE user_id = ?1)
				 AND NOT EXISTS (SELECT 1 FROM members m
					WHERE m.workspace_id = workspaces.id AND m.user_id != ?1)`,
			)
			.bind(userId),
		db
			.prepare(
				`INSERT INTO activity (workspace_id, user_id, action, details, created_at)
				 SELECT workspace_id, user_id, 'member.left', '{}', ?2 FROM members
				 WHERE user_id = ?1 AND NOT EXISTS (${STRANDED})`,
			)
			.bind(userId, Date.now()),
		...forgetPerson(db, userId),
		db.prepare(`DELETE FROM users WHERE id = ?1 AND NOT EXISTS (${STRANDED})`).bind(userId),
	]);
	if (!results.at(-1)?.meta.changes) {
		const names = (results[0]?.results ?? []).map((w) => w.name).join(", ");
		return fail(
			409,
			`You are the only owner of ${names}. Make someone else an owner, or remove the other members, first.`,
		);
	}
	const deleted = alone.map(({ id }) => id);
	const left = all.map(({ id }) => id).filter((id) => !deleted.includes(id));
	for (const { id, workspace_id } of agents) {
		if (left.includes(workspace_id)) await endAgents(db, workspace_id, [id]);
	}
	await forgetGates(c.env, userId, { deleted, left });
	clearSessionCookie(c);
	return c.json({ ok: true });
});
