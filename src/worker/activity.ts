import type { Context } from "hono";
import { type Action, type Actions, type ActivityPage, sentence } from "../shared/activity";
import { type AppEnv, fail } from "./http";

/** Only for routes outside `inWorkspace`, or before sign-in. `userId: null` means the app itself did it. */
type Where = { workspaceId?: string; userId?: string | null };

/** What is needed of a request. Work without one passes `{ env, var: {} }`, and says where in `Where`. */
type Source = { env: Env; var: Partial<Pick<Context<AppEnv>["var"], "workspaceId" | "user">> };

/** The statement that `record` runs. Put it in a `db.batch` to save a change and its line together. */
export function recording<A extends Action>(
	c: Source,
	action: A,
	details: Actions[A],
	{ workspaceId = c.var.workspaceId, userId = c.var.user?.id ?? null }: Where = {},
) {
	return c.env.DB.prepare(
		"INSERT INTO activity (workspace_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
	).bind(workspaceId ?? null, userId, action, JSON.stringify(details), Date.now());
}

/**
 * Adds a line to the workspace's activity log. Call it after a change succeeded. It never throws:
 * the change is already made, so the person shouldn't see an error for it.
 */
export async function record<A extends Action>(
	c: Source,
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

type Row = {
	id: number;
	user_id: string | null;
	action: Action;
	details: string;
	created_at: number;
	workspace_id: string;
	workspace: string;
	who: string | null;
	whom: string | null;
};
const PAGE = 50;

/**
 * One page of a workspace's activity, or of a person's in every workspace, newest first. `before` is
 * the `next` of the page above, as it came in the request, so a far page costs no more than the first.
 */
export async function readActivity(
	db: D1Database,
	of: { workspaceId: string } | { userId: string },
	before?: string,
): Promise<ActivityPage> {
	const start = Number(before ?? Number.MAX_SAFE_INTEGER);
	if (!Number.isSafeInteger(start)) return fail(400, "Invalid page");
	const [column, id] =
		"workspaceId" in of ? ["workspace_id", of.workspaceId] : ["user_id", of.userId];
	const { results } = await db
		.prepare(
			`SELECT activity.id, user_id, action, details, activity.created_at, workspace_id,
			        workspaces.name AS workspace, actor.name AS who, target.name AS whom
			 FROM activity
			 JOIN workspaces ON workspaces.id = activity.workspace_id
			 LEFT JOIN users actor ON actor.id = activity.user_id
			 LEFT JOIN users target ON target.id = json_extract(activity.details, '$.userId')
			 WHERE activity.${column} = ? AND activity.id < ?
			 ORDER BY activity.id DESC LIMIT ?`,
		)
		.bind(id, start, PAGE + 1)
		.all<Row>();
	const page = results.slice(0, PAGE);
	return {
		activity: page.map((row) => ({
			id: row.id,
			who: row.user_id === null ? null : (row.who ?? "A deleted account"),
			what: sentence(row.action, JSON.parse(row.details), row.whom ?? "a deleted account"),
			at: row.created_at,
			workspace: { id: row.workspace_id, name: row.workspace },
		})),
		next: results.length > PAGE ? (page.at(-1)?.id ?? null) : null,
	};
}
