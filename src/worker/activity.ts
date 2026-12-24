import type { Context } from "hono";
import type { Action, Actions } from "../shared/activity";
import type { AppEnv } from "./http";

/** Only for routes outside `inWorkspace`, or before sign-in. `userId: null` means the app itself did it. */
type Where = { workspaceId?: string; userId?: string | null };

/** The statement that `record` runs. Put it in a `db.batch` to save a change and its line together. */
export function recording<A extends Action>(
	c: Context<AppEnv>,
	action: A,
	details: Actions[A],
	{ workspaceId = c.var.workspaceId, userId = c.var.user?.id ?? null }: Where = {},
) {
	return c.env.DB.prepare(
		"INSERT INTO activity (workspace_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
	).bind(workspaceId, userId, action, JSON.stringify(details), Date.now());
}

/**
 * Adds a line to the workspace's activity log. Call it after a change succeeded. It never throws:
 * the change is already made, so the person shouldn't see an error for it.
 */
export async function record<A extends Action>(
	c: Context<AppEnv>,
	action: A,
	details: Actions[A],
	where?: Where,
) {
	try {
		await recording(c, action, details, where).run();
	} catch (error) {
		console.error(JSON.stringify({ message: "Activity not recorded", action, error: `${error}` }));
	}
}
