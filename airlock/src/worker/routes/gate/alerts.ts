import { Hono } from "hono";
import { type Alerts, alertId, alertInput } from "../../../shared/alerts";
import { sendAlert, senderKey } from "../../alerts";
import { type AppEnv, body, fail } from "../../http";
import { importBrowserKey } from "../../push";

const MAX_ALERTS = 10;

/** Browsers that get an alert when a change waits. Everyone sees and changes only their own. */
export const alerts = new Hono<AppEnv>();

/** Someone who left and is invited again starts without alerts. Use it like `dropInvitesBy`. */
export const dropAlertsOf = (db: D1Database, workspaceId: string, userId: string) =>
	db
		.prepare(
			`DELETE FROM alerts WHERE workspace_id = ? AND user_id = ? AND NOT EXISTS (
				SELECT 1 FROM members WHERE workspace_id = alerts.workspace_id
				AND user_id = alerts.user_id)`,
		)
		.bind(workspaceId, userId);

alerts.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		"SELECT id FROM alerts WHERE workspace_id = ? AND user_id = ? ORDER BY created_at, id",
	)
		.bind(c.var.workspaceId, c.var.user.id)
		.all<{ id: string }>();
	const { publicKey } = await senderKey(c.env.DB);
	return c.json({ publicKey, ids: results.map(({ id }) => id) } satisfies Alerts);
});

/** People can share a browser, and it has one address. The last one who turned alerts on gets them. */
alerts.put("/", async (c) => {
	const { endpoint, p256dh, auth } = await body(c, alertInput);
	await importBrowserKey(p256dh).catch(() => fail(400, "That isn't a browser's key"));
	const { workspaceId, user, sessionId } = c.var;
	const id = await alertId(workspaceId, endpoint);
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO alerts
		 (id, workspace_id, user_id, session_id, endpoint, p256dh, auth, origin, created_at)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
		 WHERE (SELECT COUNT(*) FROM alerts WHERE workspace_id = ?2 AND user_id = ?3 AND id != ?1) < ?10
		 AND EXISTS (SELECT 1 FROM members WHERE workspace_id = ?2 AND user_id = ?3)
		 AND EXISTS (SELECT 1 FROM sessions WHERE id = ?4)
		 ON CONFLICT (id) DO UPDATE SET user_id = ?3, session_id = ?4, p256dh = ?6, auth = ?7, origin = ?8`,
	)
		.bind(
			id,
			workspaceId,
			user.id,
			sessionId,
			endpoint,
			p256dh,
			auth,
			new URL(c.req.url).origin,
			Date.now(),
			MAX_ALERTS,
		)
		.run();
	if (!meta.changes) {
		return fail(409, `At most ${MAX_ALERTS} of your browsers can get alerts. Turn one off first`);
	}
	return c.json({ id });
});

const own = async (c: { env: Env; var: AppEnv["Variables"] }, id: string) =>
	(await c.env.DB.prepare("SELECT 1 FROM alerts WHERE workspace_id = ? AND user_id = ? AND id = ?")
		.bind(c.var.workspaceId, c.var.user.id, id)
		.first()) ?? fail(404, "This browser doesn't get alerts");

alerts.post("/:id/test", async (c) => {
	const id = c.req.param("id");
	await own(c, id);
	const alert = {
		title: "Alerts work",
		text: "This is how you hear about a change that waits for you.",
		path: `/w/${c.var.workspaceId}/approvals`,
	};
	const sent = await sendAlert(c.env.DB, c.var.workspaceId, alert, id);
	if (!sent) return fail(409, "The browser's push service didn't take it. Turn alerts off and on");
	return c.json({ ok: true });
});

alerts.delete("/:id", async (c) => {
	const id = c.req.param("id");
	await own(c, id);
	await c.env.DB.prepare("DELETE FROM alerts WHERE workspace_id = ? AND user_id = ? AND id = ?")
		.bind(c.var.workspaceId, c.var.user.id, id)
		.run();
	return c.json({ ok: true });
});
