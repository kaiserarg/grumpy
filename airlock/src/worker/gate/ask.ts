import { KINDS, type Operation } from "../../gate/operations";
import type { Policy } from "../../gate/policy";
import { serversInPlan } from "../billing";

/**
 * The server and the rules that hold for it, or null when there is no such server or it isn't set up yet.
 * Agents may ask only when it is `inPlan`. A person may undo on any server.
 */
export async function askable(db: D1Database, workspaceId: string, serverId: string) {
	const row = await db
		.prepare(
			`SELECT servers.id, servers.name, coalesce(servers.policy, policies.policy) AS policy FROM servers
			 LEFT JOIN policies ON policies.workspace_id = servers.workspace_id
			 WHERE servers.id = ? AND servers.workspace_id = ? AND servers.public_key IS NOT NULL`,
		)
		.bind(serverId, workspaceId)
		.first<{ id: string; name: string; policy: string | null }>();
	if (!row) return null;
	const policy: Policy = row.policy ? JSON.parse(row.policy) : { version: 1, rules: [] };
	const inPlan = (await serversInPlan(db, workspaceId)).has(row.id);
	return { server: { id: row.id, name: row.name }, policy, inPlan };
}

/** One line for the list until the server has answered with a better one. */
export function describe(operation: Operation) {
	const { label } = KINDS[operation.kind];
	const on = (() => {
		if ("path" in operation) return operation.path;
		if ("container" in operation) return operation.container;
		if ("table" in operation) {
			return `${operation.database}/${operation.table.schema}.${operation.table.name}`;
		}
		return "database" in operation ? operation.database : null;
	})();
	return on === null ? label : `${label}: ${on}`;
}

const REMOVED = "[removed]";

/** The operation without what it would have written. What it was about stays, for the history. */
export function withoutContents(operation: Operation): Operation {
	const blank = (row: Record<string, unknown>) =>
		Object.fromEntries(Object.keys(row).map((column) => [column, REMOVED]));
	switch (operation.kind) {
		case "file.write":
			return { ...operation, content: "" };
		case "file.edit":
			return { ...operation, find: REMOVED, replace: REMOVED };
		case "database.update":
			return { ...operation, set: blank(operation.set) };
		case "database.insert":
			return { ...operation, rows: operation.rows.map(blank) };
		default:
			return operation;
	}
}
