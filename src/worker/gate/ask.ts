import type { Policy } from "../../gate/policy";

/** STUB until worker 9's lands. */
export async function askable(db: D1Database, workspaceId: string, serverId: string) {
	const row = await db
		.prepare(
			`SELECT servers.id, servers.name, coalesce(servers.policy, policies.policy) AS policy FROM servers
			 LEFT JOIN policies ON policies.workspace_id = servers.workspace_id
			 WHERE servers.id = ? AND servers.workspace_id = ? AND enrolled_at IS NOT NULL`,
		)
		.bind(serverId, workspaceId)
		.first<{ id: string; name: string; policy: string | null }>();
	if (!row) return null;
	const policy: Policy = row.policy ? JSON.parse(row.policy) : { version: 1, rules: [] };
	return { server: { id: row.id, name: row.name }, policy };
}
