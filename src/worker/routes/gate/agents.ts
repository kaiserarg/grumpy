import { Hono } from "hono";
import type { AgentToken } from "../../../gate/records";
import { agentInput } from "../../../shared/agents";
import { record } from "../../activity";
import { hashToken } from "../../crypto";
import { type AppEnv, body, fail } from "../../http";
import { doorOf } from "../../mcp/door";
import { newAgentToken } from "../../mcp/tokens";
import { reportError } from "../../problems";
import { adminOnly } from "../../session";

const MOST = 50;

/** Tokens that agents sign in with, at /mcp. */
export const agents = new Hono<AppEnv>();

agents.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT agent_tokens.id, agent_tokens.name, server_ids AS serverIds, users.name AS createdBy,
		        agent_tokens.created_at AS createdAt, last_used_at AS lastUsedAt
		 FROM agent_tokens JOIN users ON users.id = agent_tokens.created_by
		 WHERE workspace_id = ? ORDER BY agent_tokens.created_at DESC, agent_tokens.id`,
	)
		.bind(c.var.workspaceId)
		.all<Omit<AgentToken, "serverIds"> & { serverIds: string | null }>();
	return c.json({
		agents: results.map(
			(row): AgentToken => ({
				...row,
				serverIds: row.serverIds === null ? null : JSON.parse(row.serverIds),
			}),
		),
	});
});

/** The token is in this answer only: we keep its hash. */
agents.post("/", adminOnly, async (c) => {
	const { name, serverIds } = await body(c, agentInput);
	const db = c.env.DB;
	const chosen = serverIds && [...new Set(serverIds)];
	if (chosen) {
		const known = await db
			.prepare(
				"SELECT count(*) AS count FROM servers WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))",
			)
			.bind(c.var.workspaceId, JSON.stringify(chosen))
			.first<number>("count");
		if (known !== chosen.length) return fail(404, "That server isn't in this workspace");
	}
	const token = newAgentToken();
	const agent: AgentToken = {
		id: await hashToken(token),
		name,
		serverIds: chosen,
		createdBy: c.var.user.name,
		createdAt: Date.now(),
		lastUsedAt: null,
	};
	const { meta } = await db
		.prepare(
			`INSERT INTO agent_tokens (id, workspace_id, name, server_ids, created_by, created_at)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6
			 WHERE (SELECT count(*) FROM agent_tokens WHERE workspace_id = ?2) < ${MOST}`,
		)
		.bind(
			agent.id,
			c.var.workspaceId,
			name,
			chosen && JSON.stringify(chosen),
			c.var.user.id,
			agent.createdAt,
		)
		.run();
	if (!meta.changes) return fail(409, `A workspace can have ${MOST} agents. Revoke one first.`);
	await record(c, "agent.created", { name });
	return c.json({ agent, token }, 201);
});

agents.delete("/:id", adminOnly, async (c) => {
	const gone = await c.env.DB.prepare(
		"DELETE FROM agent_tokens WHERE id = ? AND workspace_id = ? RETURNING id, name",
	)
		.bind(c.req.param("id") ?? "", c.var.workspaceId)
		.first<{ id: string; name: string }>();
	if (!gone) return fail(404, "That agent isn't in this workspace");
	// The token is already dead. What it still had waiting ends too.
	await doorOf(c.env, c.var.workspaceId)
		.dropAsker(gone.id)
		.catch((error) => reportError(c.env.DB, "ending a revoked agent's operations", error));
	await record(c, "agent.revoked", { name: gone.name });
	return c.json({ ok: true });
});
