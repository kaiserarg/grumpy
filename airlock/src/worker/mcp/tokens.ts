import { hashToken, newToken } from "../crypto";
import { background } from "../email";
import { gateOf } from "../gate/stub";
import { reportError } from "../problems";

/** The start of every agent's token, so that people and secret scanners recognize one. */
const PREFIX = "alk_";
const HOUR = 60 * 60 * 1000;

export const newAgentToken = () => PREFIX + newToken();

/** Who is asking, as far as a token says. `id` is the token's hash, and `serverIds` null means all. */
export type Agent = {
	id: string;
	name: string;
	workspaceId: string;
	serverIds: string[] | null;
};

/** The token's hash, or null when this can't be one of ours. */
export async function readToken(authorization: string | undefined) {
	const token = authorization?.match(/^Bearer +(alk_[0-9a-f]{64})$/i)?.[1];
	return token ? hashToken(token) : null;
}

/** Looked up again for every request, so a revoked token stops working at once. */
export async function agentWith(db: D1Database, id: string): Promise<Agent | null> {
	const row = await db
		.prepare(
			`SELECT agent_tokens.name, workspace_id, server_ids, last_used_at FROM agent_tokens
			 JOIN users ON users.id = agent_tokens.created_by
			 WHERE agent_tokens.id = ? AND users.suspended_at IS NULL`,
		)
		.bind(id)
		.first<{
			name: string;
			workspace_id: string;
			server_ids: string | null;
			last_used_at: number | null;
		}>();
	if (!row) return null;
	const now = Date.now();
	// At most one write an hour for each token.
	if ((row.last_used_at ?? 0) <= now - HOUR) {
		background(
			db.prepare("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?").bind(now, id).run(),
		);
	}
	return {
		id,
		name: row.name,
		workspaceId: row.workspace_id,
		serverIds: row.server_ids === null ? null : JSON.parse(row.server_ids),
	};
}

/**
 * Someone who can no longer make tokens leaves no working ones behind. Use it like `dropInvitesBy`, and give
 * the ids it returns to `endAgents`.
 */
export const dropAgentsBy = (db: D1Database, workspaceId: string, userId: string) =>
	db
		.prepare(
			`DELETE FROM agent_tokens WHERE workspace_id = ? AND created_by = ? AND NOT EXISTS (
				SELECT 1 FROM members WHERE workspace_id = agent_tokens.workspace_id
				AND user_id = agent_tokens.created_by AND role != 'member')
			 RETURNING id`,
		)
		.bind(workspaceId, userId);

/** Ends what deleted tokens still have open. They are dead already, so a Gate that can't be reached stops nothing. */
export async function endAgents(db: D1Database, workspaceId: string, ids: string[]) {
	for (const id of ids) {
		await gateOf(workspaceId)
			.dropAsker(id)
			.catch((error) => reportError(db, "ending a revoked agent's operations", error));
	}
}
