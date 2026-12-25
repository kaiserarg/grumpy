import { type Context, Hono } from "hono";
import { loginInput, type Me, type Role, signupInput, type Workspace } from "../../shared/schemas";
import { type SignIn, secondStepInput } from "../../shared/two-step";
import { record, recording } from "../activity";
import { isAdmin } from "../admins";
import { checkPassword, hashPassword, hashToken, newId } from "../crypto";
import { background, canSend, type Notice, sendConfirmation, sendNotice } from "../email";
import { type AppEnv, body, fail, refuseOwnEmail } from "../http";
import { FULL, INVITE_HAS_ROOM, redeemInvite } from "../invites";
import { address, countTry, passwordTry } from "../limit";
import { endSession, signedIn, startSession } from "../session";
import { endHalfSignIns, findHalfSignIn, startHalfSignIn, takeCode } from "../two-step";

export const auth = new Hono<AppEnv>();

auth.use("/signup", limit).use("/login", limit).use("/login/code", limit);

/** Stops floods from one address. */
async function limit(c: Context<AppEnv>, next: () => Promise<void>) {
	const { success } = await c.env.SIGN_IN_LIMIT.limit({ key: address(c) });
	if (!success) return fail(429, "Too many tries. Wait a minute and try again.");
	await next();
}

const TAKEN = "That email already has an account";
/** Two sign-ups with one email can both find it free. The database only takes the first. */
const takenMeanwhile = (error: Error) => {
	if (error.message.includes("UNIQUE constraint failed: users.email")) return fail(409, TAKEN);
	throw error;
};

auth.post("/signup", async (c) => {
	const input = await body(c, signupInput);
	refuseOwnEmail(input.password, input.email);
	const db = c.env.DB;
	const now = Date.now();
	const taken = await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(input.email).first();
	if (taken) return fail(409, TAKEN);
	// Each new account sends an email to an address of the visitor's choice. Invited people are
	// not counted, so a whole team can join from one office.
	if (!input.invite) {
		await countTry(c, { key: `signup:${address(c)}`, max: 20, minutes: 60 });
	}

	const userId = newId();
	const passwordHash = await hashPassword(input.password);
	const values = [userId, input.email, input.name, passwordHash, now];
	const columns = "INSERT INTO users (id, email, name, password_hash, created_at)";
	let workspaceId = newId();
	if (input.invite) {
		const inviteId = await hashToken(input.invite);
		// One batch, so of two people who sign up with a single-use invite, only one gets an account.
		const [invites, account] = await db
			.batch<{ workspace_id: string; role: Role }>([
				db
					.prepare("SELECT workspace_id, role FROM invites WHERE id = ? AND expires_at > ?")
					.bind(inviteId, now),
				db
					.prepare(
						`${columns} SELECT ?, ?, ?, ?, ? FROM invites WHERE id = ? AND expires_at > ? AND ${INVITE_HAS_ROOM}`,
					)
					.bind(...values, inviteId, now),
				...redeemInvite(db, inviteId, userId, now),
			])
			.catch(takenMeanwhile);
		const invite = invites?.results[0];
		if (!invite) return fail(400, "That invite has expired or was already used");
		if (!account?.meta.changes) return fail(409, FULL);
		workspaceId = invite.workspace_id;
		await record(c, "member.joined", { role: invite.role }, { workspaceId, userId });
	} else {
		await db
			.batch([
				db.prepare(`${columns} VALUES (?, ?, ?, ?, ?)`).bind(...values),
				db
					.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)")
					.bind(workspaceId, input.workspace ?? `${input.name}'s workspace`, now),
				db
					.prepare(
						"INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
					)
					.bind(workspaceId, userId, now),
				recording(c, "workspace.created", {}, { workspaceId, userId }),
			])
			.catch(takenMeanwhile);
	}
	background(sendConfirmation(c, { id: userId, email: input.email }));
	await startSession(c, userId);
	return c.json({ workspaceId }, 201);
});

auth.post("/login", async (c) => {
	const input = await body(c, loginInput);
	const attempt = await passwordTry(c, input.email);
	const user = await c.env.DB.prepare(
		"SELECT id, password_hash, suspended_at FROM users WHERE email = ?",
	)
		.bind(input.email)
		.first<{ id: string; password_hash: string; suspended_at: number | null }>();
	// Hash either way, so the response time doesn't tell whether the email has an account.
	const valid = user
		? await checkPassword(input.password, user.password_hash)
		: !(await hashPassword(input.password));
	if (!user || !valid) return fail(401, "Wrong email or password");
	await attempt.right();
	if (user.suspended_at)
		return fail(
			403,
			"This account is suspended. If that seems wrong, write to us on the contact page.",
		);
	const token = await startHalfSignIn(c.env.DB, user.id);
	if (token) return c.json<SignIn>({ codeFor: token });
	await startSession(c, user.id);
	return c.json<SignIn>({ codeFor: null });
});

/** The second step, with the token that /login gave. */
auth.post("/login/code", async (c) => {
	const { token, code } = await body(c, secondStepInput);
	const db = c.env.DB;
	const userId = await findHalfSignIn(db, token);
	if (!userId) return fail(409, "That took too long. Start again with your password.");
	if (!(await takeCode(c, userId, code))) {
		return fail(400, "That code isn't right, or was already used. Wait for the next one.");
	}
	await endHalfSignIns(db, userId).run();
	await startSession(c, userId);
	if (code.length > 6) background(noticeTo(c, userId, "recovery used"));
	return c.json({ ok: true });
});

async function noticeTo(c: Context<AppEnv>, userId: string, what: Notice) {
	const email = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?")
		.bind(userId)
		.first<string>("email");
	if (email) await sendNotice(c, email, what);
}

auth.post("/logout", async (c) => {
	await endSession(c);
	return c.json({ ok: true });
});

auth.get("/me", signedIn, async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT workspaces.id, workspaces.name, members.role FROM members
		 JOIN workspaces ON workspaces.id = members.workspace_id
		 WHERE members.user_id = ? ORDER BY members.created_at`,
	)
		.bind(c.var.user.id)
		.all<Workspace>();
	const unconfirmed =
		canSend(c.env) &&
		(await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ? AND confirmed_email IS NOT email")
			.bind(c.var.user.id)
			.first());
	return c.json<Me>({
		user: c.var.user,
		workspaces: results,
		confirmEmail: !!unconfirmed,
		admin: await isAdmin(c.env, c.var.user),
	});
});
