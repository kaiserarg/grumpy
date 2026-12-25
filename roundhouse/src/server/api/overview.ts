import { Hono } from "hono";
import { boardOf } from "../board/board.ts";
import { overview } from "../board/overview.ts";
import type { Hub } from "../hub.ts";

export const overviewRoutes = (hub: Hub) =>
	new Hono().get("/", (c) => {
		const days = Number(c.req.query("days") ?? 1);
		if (!Number.isInteger(days) || days < 1 || days > 31)
			return c.json({ error: "Give a number of days from 1 to 31." }, 400);
		const since = new Date(hub.now().getTime() - days * 86_400_000).toISOString();
		return c.json(overview(hub, since, boardOf(hub).idle));
	});
