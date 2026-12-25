import { type Context, Hono } from "hono";
import { ModeChange, NewQuota, Plan, QuotaChange, type QuotaList } from "../../shared/quota.ts";
import type { Hub } from "../hub.ts";
import { hubMode, ownMode, setMode } from "../quota/mode.ts";
import {
	addQuota,
	changeQuota,
	QuotaProblem,
	quotas,
	removeQuota,
	suggest,
	timeZone,
} from "../quota/quotas.ts";
import { body } from "./check.ts";

/** A QuotaProblem's own words go to the page; anything else is the hub's to handle. */
function said(c: Context, error: unknown) {
	if (error instanceof QuotaProblem) return c.json({ error: error.message }, 409);
	throw error;
}

export const quotaRoutes = (hub: Hub) =>
	new Hono()
		.get("/", (c) =>
			c.json({ quotas: quotas(hub), mode: hubMode(hub), timeZone: timeZone(hub) } satisfies QuotaList),
		)
		.post("/", body(NewQuota), (c) => {
			try {
				return c.json(addQuota(hub, c.req.valid("json")), 201);
			} catch (error) {
				return said(c, error);
			}
		})
		.get("/scopes", (c) => {
			const list = (sql: string) => hub.db.all<{ id: string; name: string }>(sql);
			return c.json({
				provider: list("SELECT id, name FROM providers ORDER BY local, name"),
				model: list("SELECT id, label AS name FROM models WHERE enabled = 1 ORDER BY label"),
				project: list("SELECT id, name FROM projects ORDER BY name"),
				app: list("SELECT id, name FROM apps ORDER BY name"),
			});
		})
		.get("/suggest", (c) => {
			const plan = Plan.safeParse(c.req.query("plan"));
			return plan.success
				? c.json(suggest(hub, plan.data))
				: c.json({ error: "Say which plan: claude, chatgpt or api." }, 400);
		})
		.get("/mode", (c) => {
			const [type, id] = [c.req.query("type"), c.req.query("id")];
			if (!type) return c.json({ own: null, mode: hubMode(hub) });
			if ((type !== "project" && type !== "app") || !id)
				return c.json({ error: "Say which project or app." }, 400);
			const own = ownMode(hub, { type, id });
			if (own === undefined) return c.json({ error: `There is no such ${type}.` }, 404);
			return c.json({ own, mode: own ?? hubMode(hub) });
		})
		.put("/mode", body(ModeChange), (c) => {
			const change = c.req.valid("json");
			return setMode(hub, change.mode, change.for)
				? c.json({ mode: change.mode ?? hubMode(hub) })
				: c.json({ error: `There is no such ${change.for?.type}.` }, 404);
		})
		.patch("/:id", body(QuotaChange), (c) => {
			try {
				const quota = changeQuota(hub, c.req.param("id"), c.req.valid("json"));
				return quota ? c.json(quota) : c.json({ error: "That quota was removed already." }, 404);
			} catch (error) {
				return said(c, error);
			}
		})
		.delete("/:id", (c) => {
			try {
				return removeQuota(hub, c.req.param("id"))
					? c.json({ ok: true })
					: c.json({ error: "That quota was removed already." }, 404);
			} catch (error) {
				return said(c, error);
			}
		});
