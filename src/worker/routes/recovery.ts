import { type Context, Hono } from "hono";
import { confirmInput, forgotInput, resetInput } from "../../shared/email";
import { hashPassword } from "../crypto";
import {
	background,
	canSend,
	linkEmail,
	sendConfirmation,
	sendNotice,
	sendReset,
	useLink,
} from "../email";
import { closeScreens } from "../gate/screens";
import { type AppEnv, body, fail, refuseOwnEmail } from "../http";
import { address } from "../limit";
import { signedIn } from "../session";
import { endHalfSignIns } from "../two-step";

/** Password reset and email confirmation, under /auth. */
export const recovery = new Hono<AppEnv>();

/** Ten tries a minute from one address. */
async function limit(c: Context<AppEnv>, next: () => Promise<void>) {
	const { success } = await c.env.AUTH_LIMIT.limit({ key: address(c) });
	if (!success) return fail(429, "Too many tries. Wait a minute and try again.");
	await next();
}
recovery.use("/forgot", limit).use("/reset/*", limit).use("/confirm", limit);

/** The answer and its timing are the same whether or not the email has an account. */
recovery.post("/forgot", async (c) => {
	const { email } = await body(c, forgotInput);
	background(sendReset(c, email));
	return c.json({ canSend: canSend(c.env) });
});

const DEAD = "That link has expired or was already used";

/** Whose link it is, so that the page can say that it is dead before anyone types a password. */
recovery.post("/reset/check", async (c) => {
	const { token } = await body(c, confirmInput);
	const email = await linkEmail(c.env.DB, "reset", token);
	return c.json({ email: email ?? fail(400, DEAD) });
});

recovery.post("/reset", async (c) => {
	const { token, password } = await body(c, resetInput);
	const db = c.env.DB;
	const email = await linkEmail(db, "reset", token);
	if (email) refuseOwnEmail(password, email);
	const hash = await hashPassword(password);
	const person = await useLink(db, "reset", token);
	if (!person) return fail(400, DEAD);
	await db.batch([
		// Whoever has the link reads that mailbox, so the address is confirmed too.
		db
			.prepare("UPDATE users SET password_hash = ?, confirmed_email = ? WHERE id = ?")
			.bind(hash, person.email, person.id),
		db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(person.id),
		db.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(person.id),
		endHalfSignIns(db, person.id),
	]);
	closeScreens(db, person.id);
	background(sendNotice(c, person.email, "password"));
	return c.json({ ok: true });
});

/** Works only when signed in to that account, so nobody can get a mailbox's owner to confirm theirs. */
recovery.post("/confirm", signedIn, async (c) => {
	const { token } = await body(c, confirmInput);
	const person = await useLink(c.env.DB, "confirm", token, c.var.user.id);
	if (!person) {
		// Opened a second time. What they wanted is done.
		const done = await c.env.DB.prepare(
			"SELECT 1 FROM users WHERE id = ? AND confirmed_email = email",
		)
			.bind(c.var.user.id)
			.first();
		return done
			? c.json({ ok: true })
			: fail(400, "That link has expired, or is for another account");
	}
	await c.env.DB.prepare("UPDATE users SET confirmed_email = ? WHERE id = ?")
		.bind(person.email, person.id)
		.run();
	return c.json({ ok: true });
});

recovery.post("/confirm/send", signedIn, async (c) => {
	const { success } = await c.env.MAIL_LIMIT.limit({ key: c.var.user.id });
	if (!success || !(await sendConfirmation(c, c.var.user))) {
		return fail(429, "We've sent a few already. Look in your spam folder, or try again later.");
	}
	return c.json({ canSend: canSend(c.env) });
});
