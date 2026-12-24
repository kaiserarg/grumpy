import type { User } from "../shared/schemas";

export const adminEmails = (env: Env) =>
	(env.ADMIN_EMAILS ?? "")
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter(Boolean);

/** Whether the address is in ADMIN_EMAILS. On its own this proves nothing: anyone can type an address. */
export const isAdminEmail = (env: Env, email: string) =>
	adminEmails(env).includes(email.toLowerCase());

/** Whether this person runs the business: their address is in ADMIN_EMAILS, and they proved it is theirs. */
export async function isAdmin(env: Env, user: User) {
	if (!isAdminEmail(env, user.email)) return false;
	const confirmed = await env.DB.prepare(
		"SELECT 1 FROM users WHERE id = ? AND email = ? AND confirmed_email = email",
	)
		.bind(user.id, user.email)
		.first();
	return confirmed !== null;
}
