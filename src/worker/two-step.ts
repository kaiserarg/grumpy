import type { Context } from "hono";
import { hashToken, newToken } from "./crypto";
import type { AppEnv } from "./http";
import { countTry, forgiveTry } from "./limit";
import { codeAt, randomText, stepAt } from "./totp";

const RECOVERY_CODES = 8;
const HALF_SIGN_IN_LIFETIME = 10 * 60_000;

/** The step a code is for, or null. The clock of a phone may be up to 30 seconds off. */
async function stepOf(secret: string, code: string, now: number) {
	for (const step of [stepAt(now), stepAt(now) - 1, stepAt(now) + 1]) {
		if ((await codeAt(secret, step)) === code) return step;
	}
	return null;
}

/**
 * Uses up a code from the person's app, or a recovery code. False when it is wrong or was used.
 * Counts wrong tries: 10 in 15 minutes and 50 a day, so guessing takes many years.
 */
export async function takeCode(c: Context<AppEnv>, userId: string, code: string) {
	const limits = [
		{ key: `code:${userId}`, max: 10, minutes: 15 },
		{ key: `code:day:${userId}`, max: 50, minutes: 24 * 60 },
	];
	await countTry(c, ...limits);
	const taken = /^\d{6}$/.test(code)
		? await takeAppCode(c.env.DB, userId, code)
		: await takeRecoveryCode(c.env.DB, userId, code);
	if (taken) await forgiveTry(c, ...limits);
	return taken;
}

async function takeAppCode(db: D1Database, userId: string, code: string) {
	const secret = await db
		.prepare("SELECT secret FROM two_step WHERE user_id = ?")
		.bind(userId)
		.first<string>("secret");
	const step = secret && (await stepOf(secret, code, Date.now()));
	if (!step) return false;
	const { meta } = await db
		.prepare("UPDATE two_step SET last_step = ?1 WHERE user_id = ?2 AND last_step < ?1")
		.bind(step, userId)
		.run();
	return meta.changes === 1;
}

async function takeRecoveryCode(db: D1Database, userId: string, code: string) {
	const { meta } = await db
		.prepare("DELETE FROM recovery_codes WHERE id = ? AND user_id = ?")
		.bind(await hashToken(code), userId)
		.run();
	return meta.changes === 1;
}

/** Replaces the person's recovery codes. They are shown once, and only their hashes are stored. */
export async function newRecoveryCodes(db: D1Database, userId: string) {
	const codes = Array.from({ length: RECOVERY_CODES }, () => randomText(16));
	const ids = await Promise.all(codes.map(hashToken));
	const statements = [
		db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
		...ids.map((id) =>
			db.prepare("INSERT INTO recovery_codes (id, user_id) VALUES (?, ?)").bind(id, userId),
		),
	];
	return { statements, codes: codes.map((code) => code.match(/.{4}/g)?.join("-") ?? code) };
}

/** After the right password: a token to come back with, and the code, if the person has a second step. */
export async function startHalfSignIn(db: D1Database, userId: string) {
	const token = newToken();
	const { meta } = await db
		.prepare(
			`INSERT INTO half_sign_ins (id, user_id, expires_at)
			 SELECT ?, user_id, ? FROM two_step WHERE user_id = ? AND enabled_at IS NOT NULL`,
		)
		.bind(await hashToken(token), Date.now() + HALF_SIGN_IN_LIFETIME, userId)
		.run();
	return meta.changes ? token : null;
}

export const findHalfSignIn = async (db: D1Database, token: string) =>
	db
		.prepare(
			`SELECT user_id FROM half_sign_ins JOIN users ON users.id = user_id
			 WHERE half_sign_ins.id = ? AND half_sign_ins.expires_at > ? AND suspended_at IS NULL`,
		)
		.bind(await hashToken(token), Date.now())
		.first<string>("user_id");

export const isTwoStepOn = async (db: D1Database, userId: string) =>
	Boolean(
		await db
			.prepare("SELECT 1 FROM two_step WHERE user_id = ? AND enabled_at IS NOT NULL")
			.bind(userId)
			.first(),
	);

/** The statements that turn it off, for one `batch`. */
export const turnOffTwoStep = (db: D1Database, userId: string) => [
	db.prepare("DELETE FROM two_step WHERE user_id = ?").bind(userId),
	db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
	endHalfSignIns(db, userId),
];

/** Run it whenever the password changes, so that the old one is of no use any more. */
export const endHalfSignIns = (db: D1Database, userId: string) =>
	db.prepare("DELETE FROM half_sign_ins WHERE user_id = ?").bind(userId);
