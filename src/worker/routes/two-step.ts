import { Hono } from "hono";
import {
	codeInput,
	type TwoStep,
	type TwoStepSetup,
	twoStepPasswordInput,
} from "../../shared/two-step";
import { confirmPassword } from "../confirm-password";
import { background, sendNotice } from "../email";
import { type AppEnv, body, fail } from "../http";
import { randomText } from "../totp";
import { endHalfSignIns, newRecoveryCodes, takeCode } from "../two-step";

/** Joined in account.ts, after its check that the person is signed in. */
export const twoStep = new Hono<AppEnv>();

const isOn = async (db: D1Database, userId: string) =>
	Boolean(
		await db
			.prepare("SELECT 1 FROM two_step WHERE user_id = ? AND enabled_at IS NOT NULL")
			.bind(userId)
			.first(),
	);

twoStep.get("/", async (c) => {
	const db = c.env.DB;
	const { id } = c.var.user;
	const codesLeft = await db
		.prepare("SELECT count(*) AS count FROM recovery_codes WHERE user_id = ?")
		.bind(id)
		.first<number>("count");
	return c.json<TwoStep>({ enabled: await isOn(db, id), codesLeft: codesLeft ?? 0 });
});

/** Begins setting it up. Nothing changes at sign-in until a code from the app was right. */
twoStep.post("/", async (c) => {
	const { password } = await body(c, twoStepPasswordInput);
	await confirmPassword(c, password);
	const secret = randomText(32);
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO two_step (user_id, secret) VALUES (?, ?)
		 ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, last_step = 0
		 WHERE enabled_at IS NULL`,
	)
		.bind(c.var.user.id, secret)
		.run();
	if (!meta.changes) return fail(409, "Two-step sign-in is already on");
	const issuer = new URL(c.req.url).hostname;
	const label = encodeURIComponent(`${issuer}:${c.var.user.email}`);
	const uri = `otpauth://totp/${label}?secret=${secret.toUpperCase()}&issuer=${encodeURIComponent(issuer)}`;
	return c.json<TwoStepSetup>({ secret, uri }, 201);
});

twoStep.post("/confirm", async (c) => {
	const { code } = await body(c, codeInput);
	const db = c.env.DB;
	const { id, email } = c.var.user;
	if (await isOn(db, id)) return fail(409, "Two-step sign-in is already on");
	if (!(await takeCode(c, id, code))) {
		return fail(400, "That code isn't right. Check that your phone's clock is set automatically.");
	}
	const { statements, codes } = await newRecoveryCodes(db, id);
	await db.batch([
		db.prepare("UPDATE two_step SET enabled_at = ? WHERE user_id = ?").bind(Date.now(), id),
		...statements,
	]);
	background(sendNotice(c, email, "two-step on"));
	return c.json({ codes });
});

twoStep.post("/codes", async (c) => {
	const { password } = await body(c, twoStepPasswordInput);
	await confirmPassword(c, password);
	const { id, email } = c.var.user;
	if (!(await isOn(c.env.DB, id))) return fail(409, "Two-step sign-in is off");
	const { statements, codes } = await newRecoveryCodes(c.env.DB, id);
	await c.env.DB.batch(statements);
	background(sendNotice(c, email, "recovery codes"));
	return c.json({ codes });
});

twoStep.delete("/", async (c) => {
	const { password } = await body(c, twoStepPasswordInput);
	await confirmPassword(c, password);
	const db = c.env.DB;
	const { id, email } = c.var.user;
	const wasOn = await isOn(db, id);
	await db.batch([
		db.prepare("DELETE FROM two_step WHERE user_id = ?").bind(id),
		db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(id),
		endHalfSignIns(db, id),
	]);
	if (wasOn) background(sendNotice(c, email, "two-step off"));
	return c.json({ ok: true });
});
