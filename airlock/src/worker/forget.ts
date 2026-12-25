import { gateOf } from "./gate/stub";
import { reportError } from "./problems";

/** Workspaces that would be left without an owner if the person (?1) went. */
export const STRANDED = `
	SELECT workspaces.name FROM members me
	JOIN workspaces ON workspaces.id = me.workspace_id
	WHERE me.user_id = ?1 AND me.role = 'owner'
	AND EXISTS (SELECT 1 FROM members m WHERE m.workspace_id = me.workspace_id AND m.user_id != ?1)
	AND NOT EXISTS (SELECT 1 FROM members m
		WHERE m.workspace_id = me.workspace_id AND m.user_id != ?1 AND m.role = 'owner')`;

/**
 * What the database doesn't delete along with a person by itself, for the batch that deletes them.
 * Runs before that, and does nothing if they can't be deleted.
 */
export const forgetPerson = (db: D1Database, userId: string) =>
	[
		// Emails to them, and those they made the app send, which have their name in them. Older ones to
		// the same address may be someone else's: anyone can sign up with an address.
		`DELETE FROM outbox WHERE NOT EXISTS (${STRANDED}) AND (sent_by = ?1 OR EXISTS (
			SELECT 1 FROM users WHERE id = ?1 AND email = to_email AND users.created_at <= outbox.created_at))`,
		// What they wrote while signed out, if the address is known to be theirs.
		`DELETE FROM support_messages WHERE NOT EXISTS (${STRANDED})
			AND email = (SELECT email FROM users WHERE id = ?1 AND confirmed_email = email)`,
		// An admin may have searched for their address.
		`UPDATE admin_log SET target = '[deleted]' WHERE NOT EXISTS (${STRANDED})
			AND instr(lower(target), (SELECT email FROM users WHERE id = ?1)) > 0`,
	].map((sql) => db.prepare(sql).bind(userId));

/** Where a deleted person can still be found, as `table.column`, with the reason. */
export const KEPT: Record<string, string> = {
	"activity.user_id":
		"A random id that no longer leads to anyone, so the workspace's log stays whole",
	"activity.details": "The same id, when others did something to them",
	"policies.updated_by": "The same id, so that it is clear who last changed the rules",
	"admin_log.target": "The same id, so that what admins did can be checked",
	"admin_log.admin_id": "The same id",
	"invites.email": "Another workspace's open invite to them. It goes within a week",
};

/**
 * What the workspaces' Gates keep, after the database let go. One that can't be reached doesn't stop the
 * others, and shows up under Problems.
 */
export async function forgetGates(
	env: Env,
	personId: string,
	{ deleted, left }: { deleted: string[]; left: string[] },
) {
	const results = await Promise.allSettled([
		...deleted.map((id) => gateOf(id).erase()),
		...left.map((id) => gateOf(id).forgetPerson(personId)),
	]);
	for (const result of results) {
		if (result.status === "rejected") reportError(env.DB, "forgetting operations", result.reason);
	}
}
