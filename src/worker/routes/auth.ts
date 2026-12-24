import { Hono } from "hono";
import { loginInput, type Me, type Role, signupInput, type Workspace } from "../../shared/schemas";
import { recording } from "../activity";
import { checkPassword, hashPassword, hashToken, newId } from "../crypto";
import { background, canSend, sendConfirmation } from "../email";
import { type AppEnv, body, fail } from "../http";
import { endSession, signedIn, startSession } from "../session";

export const auth = new Hono<AppEnv>();

auth.use("/signup", limit).use("/login", limit);

/** Ten tries a minute from one address, for everything that guesses, or sends email. */
export async function limit(c: import("hono").Context<AppEnv>, next: () => Promise<void>) {
	const key = c.req.header("cf-connecting-ip") ?? "local";
	const { success } = await c.env.AUTH_LIMIT.limit({ key });
	if (!success) return fail(429, "Too many tries. Wait a minute and try again.");
	await next();
}

auth.post("/signup", async (c) => {
	const input = await body(c, signupInput);
	const db = c.env.DB;
	const now = Date.now();
	const taken = await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(input.email).first();
	if (taken) return fail(409, "That email already has an account");

	const invite = input.invite
		? await db
				.prepare("SELECT workspace_id, role FROM invites WHERE id = ? AND expires_at > ?")
				.bind(await hashToken(input.invite), now)
				.first<{ workspace_id: string; role: Role }>()
		: null;
	if (input.invite && !invite) return fail(400, "That invite has expired");

	const userId = newId();
	const workspaceId = invite?.workspace_id ?? newId();
	const statements = [
		db
			.prepare(
				"INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(userId, input.email, input.name, await hashPassword(input.password), now),
	];
	if (!invite) {
		statements.push(
			db
				.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)")
				.bind(workspaceId, input.workspace ?? `${input.name}'s workspace`, now),
		);
	}
	statements.push(
		db
			.prepare("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)")
			.bind(workspaceId, userId, invite?.role ?? "owner", now),
	);
	const where = { workspaceId, userId };
	statements.push(
		invite
			? recording(c, "member.joined", { role: invite.role }, where)
			: recording(c, "workspace.created", {}, where),
	);
	await db.batch(statements);
	background(sendConfirmation(c, { id: userId, email: input.email }));
	await startSession(c, userId);
	return c.json({ workspaceId }, 201);
});

auth.post("/login", async (c) => {
	const input = await body(c, loginInput);
	const user = await c.env.DB.prepare("SELECT id, password_hash FROM users WHERE email = ?")
		.bind(input.email)
		.first<{ id: string; password_hash: string }>();
	// Hash either way, so the response time doesn't tell whether the email has an account.
	const valid = user
		? await checkPassword(input.password, user.password_hash)
		: !(await hashPassword(input.password));
	if (!user || !valid) return fail(401, "Wrong email or password");
	await startSession(c, user.id);
	return c.json({ ok: true });
});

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
	return c.json<Me>({ user: c.var.user, workspaces: results, confirmEmail: !!unconfirmed });
});
