import { Hono } from "hono";
import { type Action, type ActivityPage, sentence } from "../../shared/activity";
import { type AppEnv, fail } from "../http";
import { adminOnly } from "../session";

const PAGE = 50;
const DELETED = "a deleted account";

/** One page: the workspace, the id to start before, and how many. */
export const PAGE_QUERY = `SELECT activity.id, activity.user_id, activity.action, activity.details, activity.created_at,
	        actor.name AS who, target.name AS whom
	 FROM activity
	 LEFT JOIN users actor ON actor.id = activity.user_id
	 LEFT JOIN users target ON target.id = json_extract(activity.details, '$.userId')
	 WHERE activity.workspace_id = ? AND activity.id < ?
	 ORDER BY activity.id DESC LIMIT ?`;

/** Mounted under /workspaces/:workspaceId, which has already checked membership. */
export const activity = new Hono<AppEnv>();
activity.use(adminOnly);

/** Newest first. `?before=ID` gives the lines older than that one, so a far page costs no more than the first. */
activity.get("/", async (c) => {
	const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
	if (!Number.isSafeInteger(before)) return fail(400, "Invalid page");
	const { results } = await c.env.DB.prepare(PAGE_QUERY)
		.bind(c.var.workspaceId, before, PAGE + 1)
		.all<{
			id: number;
			user_id: string | null;
			action: Action;
			details: string;
			created_at: number;
			who: string | null;
			whom: string | null;
		}>();
	const page = results.slice(0, PAGE);
	return c.json<ActivityPage>({
		activity: page.map((row) => ({
			id: row.id,
			who: row.user_id === null ? null : (row.who ?? "A deleted account"),
			what: sentence(row.action, JSON.parse(row.details), row.whom ?? DELETED),
			at: row.created_at,
		})),
		next: results.length > PAGE ? (page.at(-1)?.id ?? null) : null,
	});
});
