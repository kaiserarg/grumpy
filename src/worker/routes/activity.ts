import { Hono } from "hono";
import { readActivity } from "../activity";
import type { AppEnv } from "../http";
import { adminOnly } from "../session";

/** Mounted under /workspaces/:workspaceId, which has already checked membership. */
export const activity = new Hono<AppEnv>();

activity.get("/", adminOnly, async (c) =>
	c.json(await readActivity(c.env.DB, { workspaceId: c.var.workspaceId }, c.req.query("before"))),
);
