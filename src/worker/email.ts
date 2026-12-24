import { waitUntil } from "cloudflare:workers";
import type { Context } from "hono";
import { product } from "../shared/product";
import type { Role } from "../shared/schemas";
import { adminEmails } from "./admins";
import { hashToken, newId, newToken } from "./crypto";
import { type AppEnv, fail } from "./http";
import { address, minutesToWait } from "./limit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** In minutes, as limits take it. */
const A_DAY = DAY / MINUTE;
const MAX_ATTEMPTS = 5;
const BATCH = 20;

export type Message = { to: string; subject: string; text: string };
/** Sends one message, and throws when it couldn't. To use another provider, return it from `mailer`. */
export type Mailer = (message: Message) => Promise<unknown>;

/** The email provider, once it is set up: Cloudflare's, with an `EMAIL` binding and `EMAIL_FROM`. */
function mailer(env: Env): Mailer | undefined {
	const { EMAIL, EMAIL_FROM } = env as Env & { EMAIL?: SendEmail; EMAIL_FROM?: string };
	const from = { name: product.name, email: EMAIL_FROM ?? "" };
	if (EMAIL && EMAIL_FROM) return (message) => EMAIL.send({ from, ...message });
}

export const canSend = (env: Env) => mailer(env) !== undefined;

/** Finishes the work after the response, so neither its time nor its failure shows. */
export function background(work: Promise<unknown>) {
	waitUntil(
		work.catch((error: Error) =>
			console.error(JSON.stringify({ message: error.message, stack: error.stack })),
		),
	);
}

/**
 * The only way to send email. Stores the message in the outbox, where it waits for a provider.
 * Pass `sentBy` when a person makes the app write to someone else, and `goodFor` when the text expires.
 */
export async function sendEmail(
	env: Env,
	{ to, subject, text, sentBy, goodFor = DAY }: Message & { sentBy?: string; goodFor?: number },
) {
	const now = Date.now();
	await env.DB.prepare(
		`INSERT INTO outbox (id, to_email, subject, text, sent_by, created_at, next_try_at, send_before)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(newId(), to, subject.replace(/\s+/g, " "), text, sentBy ?? null, now, now, now + goodFor)
		.run();
	if (canSend(env)) background(deliver(env));
}

/** Sends what is waiting. Runs after each new message, and on a schedule to try failed ones again. */
export async function deliver(env: Env, send = mailer(env)) {
	if (!send) return;
	const db = env.DB;
	const now = Date.now();
	await db
		.prepare(
			`UPDATE outbox SET status = 'failed', error = coalesce(error, 'Too old to send')
			 WHERE status = 'waiting' AND send_before <= ?`,
		)
		.bind(now)
		.run();
	// Moving next_try_at claims the messages, so two runs at once don't both send them.
	const { results } = await db
		.prepare(
			`UPDATE outbox SET attempts = attempts + 1, next_try_at = ? + (1 << attempts) * ?
			 WHERE id IN (SELECT id FROM outbox WHERE status = 'waiting' AND next_try_at <= ?
			              ORDER BY next_try_at LIMIT ?)
			 RETURNING id, to_email, subject, text, attempts`,
		)
		.bind(now, 5 * MINUTE, now, BATCH)
		.all<{ id: string; to_email: string; subject: string; text: string; attempts: number }>();
	const outcomes = results.map(async ({ id, to_email, subject, text, attempts }) => {
		const signed = `${text}\n\n${product.name}`;
		const error = await send({ to: to_email, subject, text: signed }).then(
			() => null,
			(e: Error) => e.message || "Unknown error",
		);
		const status = error === null ? "sent" : attempts < MAX_ATTEMPTS ? "waiting" : "failed";
		// The link is in the mailbox now, so nobody who reads the outbox needs it.
		const kept = status === "sent" ? text.replace(/[0-9a-f]{64}/g, "[removed]") : text;
		await db
			.prepare("UPDATE outbox SET status = ?, error = ?, sent_at = ?, text = ? WHERE id = ?")
			.bind(status, error, error === null ? Date.now() : null, kept, id)
			.run();
	});
	await Promise.all(outcomes);
}

const LINK_LIFETIME = { reset: HOUR, confirm: 7 * DAY };
type Purpose = keyof typeof LINK_LIFETIME;
type Person = { id: string; email: string };

/** Makes a link of which the database only keeps the hash. Undefined after three in an hour. */
async function makeLink(c: Context<AppEnv>, purpose: Purpose, person: Person) {
	const token = newToken();
	const now = Date.now();
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO email_tokens (id, user_id, email, purpose, created_at, expires_at)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6
		 WHERE (SELECT count(*) FROM email_tokens
		        WHERE user_id = ?2 AND purpose = ?4 AND created_at > ?7) < 3`,
	)
		.bind(
			await hashToken(token),
			person.id,
			person.email,
			purpose,
			now,
			now + LINK_LIFETIME[purpose],
			now - HOUR,
		)
		.run();
	if (meta.changes) return `${new URL(c.req.url).origin}/${purpose}/${token}`;
}

/** False when they have asked too often. Call it after sign-up, and after an email address changes. */
export async function sendConfirmation(c: Context<AppEnv>, person: Person) {
	// Also when a stranger signs up with this address, deletes the account and starts over.
	const limit = { key: `confirm:to:${person.email}`, max: 5, minutes: A_DAY };
	if (await minutesToWait(c, limit)) return false;
	const link = await makeLink(c, "confirm", person);
	if (!link) return false;
	await sendEmail(c.env, {
		to: person.email,
		subject: "Confirm your email address",
		text: `Open this link to confirm that this is your email address:\n\n${link}\n\nIt works for 7 days. If you didn't create an account, you can ignore this message.`,
		goodFor: LINK_LIFETIME.confirm,
	});
	return true;
}

export async function sendReset(c: Context<AppEnv>, email: string) {
	const person = await c.env.DB.prepare("SELECT id, email FROM users WHERE email = ?")
		.bind(email)
		.first<Person>();
	const link = person && (await makeLink(c, "reset", person));
	if (!link) return;
	await sendEmail(c.env, {
		to: person.email,
		subject: "Reset your password",
		text: `Open this link to choose a new password:\n\n${link}\n\nIt works once, for an hour. If you didn't ask for this, you can ignore this message: your password stays the same.`,
		goodFor: LINK_LIFETIME.reset,
	});
}

/**
 * Keeps people from using invites to flood strangers: 50 a day by one person, 100 from one network
 * address, and 3 to one email address. Counted apart from the outbox, which forgets deleted accounts.
 */
export async function limitInvites(c: Context<AppEnv>, to: string) {
	const { success } = await c.env.MAIL_LIMIT.limit({ key: c.var.user.id });
	if (!success) return fail(429, "Too many emails at once. Wait a minute and try again.");
	const wait = await minutesToWait(
		c,
		{ key: `invite:by:${c.var.user.id}`, max: 50, minutes: A_DAY },
		{ key: `invite:from:${address(c)}`, max: 100, minutes: A_DAY },
		{ key: `invite:to:${to}`, max: 3, minutes: A_DAY },
	);
	if (wait) return fail(429, "Enough invites were emailed today. Copy the link instead.");
}

/** Use inside a workspace. */
export async function sendInvite(c: Context<AppEnv>, to: string, token: string) {
	const { user, workspaceId } = c.var;
	const workspace = await c.env.DB.prepare("SELECT name FROM workspaces WHERE id = ?")
		.bind(workspaceId)
		.first<{ name: string }>();
	await sendEmail(c.env, {
		to,
		subject: `${user.name} invited you to ${workspace?.name}`,
		text: `${user.name} (${user.email}) invited you to join ${workspace?.name}. Open this link to accept:\n\n${new URL(c.req.url).origin}/join/${token}\n\nIt works for 7 days. If you don't know this person, you can ignore this message.`,
		sentBy: user.id,
		goodFor: 7 * DAY,
	});
}

/** Sends a message that repeating an action would send again. At most three an hour to one address. */
async function notify(env: Env, message: Message) {
	const recent = await env.DB.prepare(
		"SELECT count(*) AS count FROM outbox WHERE created_at > ? AND to_email = ? AND subject = ?",
	)
		.bind(Date.now() - HOUR, message.to, message.subject.replace(/\s+/g, " "))
		.first<{ count: number }>();
	if (!recent || recent.count < 3) await sendEmail(env, message);
}

const IF_YOU = "If you did this, there is nothing to do. If you didn't,";
const NOTICES = {
	email: {
		subject: "Your email address was changed",
		text: (origin: string) =>
			`Your account at ${origin} now uses another email address, so you can't sign in with this one any more.\n\n${IF_YOU} someone else has your password: contact us right away.`,
	},
	password: {
		subject: "Your password was changed",
		text: (origin: string) =>
			`The password of your account at ${origin} was changed, and your other devices were signed out.\n\n${IF_YOU} choose a new password now: ${origin}/forgot`,
	},
	"two-step on": {
		subject: "Two-step sign-in is on",
		text: (origin: string) =>
			`Signing in to your account at ${origin} now needs a code from an authenticator app too. Keep your recovery codes somewhere safe.\n\n${IF_YOU} someone else has your password: contact us right away.`,
	},
	"two-step off": {
		subject: "Two-step sign-in is off",
		text: (origin: string) =>
			`Signing in to your account at ${origin} only needs your password again.\n\n${IF_YOU} choose a new password now: ${origin}/forgot`,
	},
	"two-step reset": {
		subject: "We turned off your two-step sign-in",
		text: (origin: string) =>
			`Someone told us that you lost your phone, so signing in to your account at ${origin} only needs your password for now. You can turn two-step sign-in on again under Account > Security.\n\nIf that wasn't you, choose a new password now: ${origin}/forgot`,
	},
	"recovery codes": {
		subject: "You have new recovery codes",
		text: (origin: string) =>
			`New recovery codes were made for your account at ${origin}. The old ones don't work any more.\n\n${IF_YOU} choose a new password now: ${origin}/forgot`,
	},
	"recovery used": {
		subject: "A recovery code was used",
		text: (origin: string) =>
			`Someone signed in to your account at ${origin} with your password and one of your recovery codes. That code is used up.\n\n${IF_YOU} choose a new password now: ${origin}/forgot`,
	},
};
export type Notice = keyof typeof NOTICES;

/** Tells people that their account changed, in case it wasn't them. Send it with `background`. */
export function sendNotice(c: Context<AppEnv>, to: string, what: Notice) {
	const { subject, text } = NOTICES[what];
	return notify(c.env, { to, subject, text: text(new URL(c.req.url).origin) });
}

/** Tells someone what another person did to their place in the workspace. Send it with `background`. */
export async function sendMembership(c: Context<AppEnv>, to: string, now: Role | "removed") {
	const { user, workspaceId } = c.var;
	const name = await c.env.DB.prepare("SELECT name FROM workspaces WHERE id = ?")
		.bind(workspaceId)
		.first<string>("name");
	const link = `${new URL(c.req.url).origin}/w/${workspaceId}/settings`;
	const messages = {
		owner: {
			subject: `You now own ${name}`,
			text: `${user.name} (${user.email}) made you the owner of ${name}. You decide who is an admin, what plan it is on, and whether it is kept:\n\n${link}`,
		},
		admin: {
			subject: `You are now an admin of ${name}`,
			text: `${user.name} (${user.email}) made you an admin of ${name}. You can invite and remove members, and change its settings:\n\n${link}/members`,
		},
		member: {
			subject: `You are no longer an admin of ${name}`,
			text: `${user.name} (${user.email}) made you a member of ${name}. You can still open it, but not manage it. Invite links that you made have stopped working.`,
		},
		removed: {
			subject: `You were removed from ${name}`,
			text: `${user.name} (${user.email}) removed you from ${name}, so you can't open it any more. Your account and your other workspaces are not affected.`,
		},
	};
	await notify(c.env, { to, ...messages[now] });
}

/** The address a link that still works was sent to. Doesn't use it up. */
export const linkEmail = async (db: D1Database, purpose: Purpose, token: string) =>
	db
		.prepare(
			`SELECT email FROM email_tokens JOIN users USING (email)
			 WHERE email_tokens.id = ? AND purpose = ? AND expires_at > ? AND users.id = user_id`,
		)
		.bind(await hashToken(token), purpose, Date.now())
		.first<string>("email");

/** Tells the business's admins that someone wrote on /contact, once an hour at most. */
export async function sendMessageAlert(c: Context<AppEnv>) {
	const subject = "Someone wrote on the contact page";
	const recent = await c.env.DB.prepare(
		"SELECT 1 FROM outbox WHERE created_at > ? AND subject = ? LIMIT 1",
	)
		.bind(Date.now() - HOUR, subject)
		.first();
	// Without a provider they'd only find this in the outbox, next to the messages themselves.
	if (recent || !canSend(c.env)) return;
	const text = `Read it at ${new URL(c.req.url).origin}/admin/messages. For the next hour we won't write again if more come in.`;
	for (const to of adminEmails(c.env)) await sendEmail(c.env, { to, subject, text });
}

/** Uses up a link, and returns whose it was, with the address it went to. Null when it was used, has expired, or is made up. */
export async function useLink(db: D1Database, purpose: Purpose, token: string, userId?: string) {
	return db
		.prepare(
			`DELETE FROM email_tokens
			 WHERE id = ?1 AND purpose = ?2 AND expires_at > ?3 AND user_id = coalesce(?4, user_id)
			   AND email = (SELECT email FROM users WHERE users.id = email_tokens.user_id)
			 RETURNING user_id AS id, email`,
		)
		.bind(await hashToken(token), purpose, Date.now(), userId ?? null)
		.first<Person>();
}
