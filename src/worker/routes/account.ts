import { type Context, Hono } from "hono";
import {
	deleteAccountInput,
	deviceName,
	emailInput,
	passwordInput,
	profileInput,
	type Session,
} from "../../shared/account";
import { checkPassword, hashPassword } from "../crypto";
import { background, sendConfirmation, sendEmail } from "../email";
import { download, PERSON } from "../export";
import { type AppEnv, body, fail } from "../http";
import { clearSessionCookie, signedIn } from "../session";

/** The signed-in person's own account. Every query filters by `c.var.user.id`. */
export const account = new Hono<AppEnv>();
account.use(signedIn);

/** Stops anyone who found an open screen: big changes need the password, with few tries. */
async function confirmPassword(c: Context<AppEnv>, password: string) {
	const { success } = await c.env.AUTH_LIMIT.limit({ key: `password:${c.var.user.id}` });
	if (!success) return fail(429, "Too many tries. Wait a minute and try again.");
	const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?")
		.bind(c.var.user.id)
		.first<{ password_hash: string }>();
	if (!row || !(await checkPassword(password, row.password_hash))) fail(403, "Wrong password");
}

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
	if (email !== c.var.user.email) background(tellBothAddresses(c, email));
	return c.json({ ok: true });
});

async function tellBothAddresses(c: Context<AppEnv>, email: string) {
	const { id, email: old } = c.var.user;
	await sendConfirmation(c, { id, email });
	// Only an address this person proved is theirs, so nobody can use this to write to strangers.
	const row = await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ? AND confirmed_email = ?")
		.bind(id, old)
		.first();
	if (!row) return;
	await sendEmail(c.env, {
		to: old,
		subject: "Your email address was changed",
		text: `Your account now uses ${email} instead of this address. If that wasn't you, contact the people who run ${new URL(c.req.url).host} right away.`,
	});
}

account.put("/password", async (c) => {
	const input = await body(c, passwordInput);
	await confirmPassword(c, input.current);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(
			await hashPassword(input.password),
			c.var.user.id,
		),
		endOtherSessions(c),
		c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset'").bind(
			c.var.user.id,
		),
	]);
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
	return c.json({ ok: true });
});

account.delete("/sessions/:id", async (c) => {
	const { meta } = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id = ?")
		.bind(c.var.user.id, c.req.param("id"))
		.run();
	if (!meta.changes) return fail(404, "That device is already signed out");
	return c.json({ ok: true });
});

/** Workspaces that would be left without an owner if the person (?1) went. */
const STRANDED = `
	SELECT workspaces.name FROM members me
	JOIN workspaces ON workspaces.id = me.workspace_id
	WHERE me.user_id = ?1 AND me.role = 'owner'
	AND EXISTS (SELECT 1 FROM members m WHERE m.workspace_id = me.workspace_id AND m.user_id != ?1)
	AND NOT EXISTS (SELECT 1 FROM members m
		WHERE m.workspace_id = me.workspace_id AND m.user_id != ?1 AND m.role = 'owner')`;

/** Deletes the person, and the workspaces that nobody else is in. */
account.delete("/", async (c) => {
	const { password } = await body(c, deleteAccountInput);
	await confirmPassword(c, password);
	const db = c.env.DB;
	const userId = c.var.user.id;
	// One transaction, and each step checks again, so someone joining meanwhile can't be stranded.
	const [stranded, , , deleted] = await db.batch<{ name: string }>([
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
		db.prepare(`DELETE FROM users WHERE id = ?1 AND NOT EXISTS (${STRANDED})`).bind(userId),
	]);
	if (!deleted?.meta.changes) {
		const names = (stranded?.results ?? []).map((w) => w.name).join(", ");
		return fail(
			409,
			`You are the only owner of ${names}. Make someone else an owner, or remove the other members, first.`,
		);
	}
	clearSessionCookie(c);
	return c.json({ ok: true });
});
