const DAY = 24 * 60 * 60 * 1000;

/** Rows nobody needs any more: each table's time column, and for how long to keep a row after it. */
export const OLD = [
	{ table: "sessions", column: "expires_at", keep: 0 },
	{ table: "invites", column: "expires_at", keep: 0 },
	{ table: "enrollments", column: "expires_at", keep: 0 },
	{ table: "tries", column: "expires_at", keep: 0 },
	{ table: "half_sign_ins", column: "expires_at", keep: 0 },
	{ table: "email_tokens", column: "expires_at", keep: 0 },
	// Stripe can deliver an event again for 30 days.
	{ table: "stripe_events", column: "handled_at", keep: 35 * DAY },
	{ table: "support_messages", column: "done_at", keep: 180 * DAY },
	{ table: "outbox", column: "created_at", keep: 30 * DAY },
	{ table: "problems", column: "last_at", keep: 30 * DAY },
	{ table: "admin_log", column: "created_at", keep: 365 * DAY },
];

/** Runs once a day, from main.ts. */
export async function cleanUp(db: D1Database, now = Date.now()) {
	await db.batch(
		OLD.map(({ table, column, keep }) =>
			db.prepare(`DELETE FROM ${table} WHERE ${column} <= ?`).bind(now - keep),
		),
	);
}
