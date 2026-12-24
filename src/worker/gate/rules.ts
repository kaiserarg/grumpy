import type { Policy } from "../../gate/policy";

/** Without rules, looking runs and changes wait for a person. */
const NO_RULES: Policy = { version: 1, rules: [] };

/** The service's rules for a server: its own, or else the workspace's. Null if it isn't in the workspace. */
export async function policyFor(
	db: D1Database,
	workspaceId: string,
	serverId: string,
): Promise<Policy | null> {
	const row = await db
		.prepare(
			`SELECT coalesce(servers.policy, policies.policy) AS policy FROM servers
			 LEFT JOIN policies ON policies.workspace_id = servers.workspace_id
			 WHERE servers.workspace_id = ? AND servers.id = ?`,
		)
		.bind(workspaceId, serverId)
		.first<{ policy: string | null }>();
	if (!row) return null;
	return row.policy ? (JSON.parse(row.policy) as Policy) : NO_RULES;
}
