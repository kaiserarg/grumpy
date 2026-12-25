import { createMiddleware } from "hono/factory";
import { record } from "../activity";
import { hashToken } from "../crypto";
import { type AppEnv, fail } from "../http";
import { minutesToWait } from "../limit";

const TRIED = /\/operations\/[^/]+\/(approve|deny|undo)\/?$/;

/**
 * An agent's token opens /mcp and nothing else, so it can never approve, not even next to a person's
 * cookie. The workspace that the token belongs to sees that it was tried.
 */
export const refuseAgents = createMiddleware<AppEnv>(async (c, next) => {
	const token = c.req.header("authorization")?.match(/^bearer\s+(alk_\S+)/i)?.[1];
	if (!token) return next();
	const id = await hashToken(token);
	const agent = await c.env.DB.prepare("SELECT workspace_id, name FROM agent_tokens WHERE id = ?")
		.bind(id)
		.first<{ workspace_id: string; name: string }>();
	// An agent that keeps trying shouldn't fill the log.
	if (agent && !(await minutesToWait(c, { key: `agent-refused:${id}`, max: 20, minutes: 60 }))) {
		const tried = (c.req.path.match(TRIED)?.[1] ?? "other") as
			| "approve"
			| "deny"
			| "undo"
			| "other";
		const where = { workspaceId: agent.workspace_id, userId: null };
		await record(c, "agent.refused", { agent: agent.name, tried }, where);
	}
	return fail(403, "Agents can't do this. A person has to, signed in to the app");
});
