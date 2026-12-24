/** Rows nobody can use any more. A table with an expiry gets a line here. */
const EXPIRED = [
	"DELETE FROM sessions WHERE expires_at <= ?",
	"DELETE FROM invites WHERE expires_at <= ?",
	"DELETE FROM tries WHERE expires_at <= ?",
];

/** Runs once a day; see `triggers` in cloudflare.config.ts. */
export async function cleanUp(db: D1Database, now = Date.now()) {
	await db.batch(EXPIRED.map((sql) => db.prepare(sql).bind(now)));
}
