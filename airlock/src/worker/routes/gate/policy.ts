import { Hono } from "hono";
import type { Policy } from "../../../gate/policy";
import { NO_RULES, type PolicyAnswer, policyInput } from "../../../shared/rules";
import { record } from "../../activity";
import { type AppEnv, body, fail } from "../../http";
import { adminOnly } from "../../session";

/** The workspace's rules. A server's own file can only make them stricter, and nothing here can change it. */
export const policy = new Hono<AppEnv>();

policy.get("/", async (c) => {
	const row = await c.env.DB.prepare(
		`SELECT policy, updated_at, (SELECT name FROM users WHERE id = updated_by) AS name
		 FROM policies WHERE workspace_id = ?`,
	)
		.bind(c.var.workspaceId)
		.first<{ policy: string; updated_at: number; name: string | null }>();
	return c.json<PolicyAnswer>({
		policy: row ? (JSON.parse(row.policy) as Policy) : NO_RULES,
		updatedAt: row?.updated_at ?? null,
		updatedBy: row ? (row.name ?? "A deleted account") : null,
	});
});

policy.put("/", adminOnly, async (c) => {
	const input = await body(c, policyInput);
	// One statement, so of two people who save at once, one is told. A time is never used twice.
	const saved = await c.env.DB.prepare(
		`INSERT INTO policies (workspace_id, policy, updated_by, updated_at)
		 SELECT ?1, ?2, ?3, ?4
		 WHERE ?5 OR (SELECT updated_at FROM policies WHERE workspace_id = ?1) IS ?6
		 ON CONFLICT (workspace_id) DO UPDATE SET policy = excluded.policy,
			updated_by = excluded.updated_by, updated_at = max(excluded.updated_at, updated_at + 1)
		 RETURNING updated_at`,
	)
		.bind(
			c.var.workspaceId,
			JSON.stringify(input.policy),
			c.var.user.id,
			Date.now(),
			input.basedOn === undefined ? 1 : 0,
			input.basedOn ?? null,
		)
		.first<{ updated_at: number }>();
	if (!saved)
		return fail(409, "Someone else just changed the rules. Look at theirs, then try again.");
	await record(c, "rules.changed", { rules: input.policy.rules.length });
	return c.json<PolicyAnswer>({
		policy: input.policy,
		updatedAt: saved.updated_at,
		updatedBy: c.var.user.name,
	});
});
