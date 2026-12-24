import type { Context } from "hono";
import { checkPassword } from "./crypto";
import { type AppEnv, fail } from "./http";
import { passwordTry } from "./limit";

/** Stops anyone who found an open screen: big changes need the password, with few tries. */
export async function confirmPassword(c: Context<AppEnv>, password: string) {
	const attempt = await passwordTry(c, c.var.user.email);
	const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?")
		.bind(c.var.user.id)
		.first<{ password_hash: string }>();
	if (!row || !(await checkPassword(password, row.password_hash))) fail(403, "Wrong password");
	await attempt.right();
}
