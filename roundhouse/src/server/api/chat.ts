import { Hono } from "hono";
import type { Hub } from "../hub.ts";

export const chat = (hub: Hub) =>
	new Hono().get("/", (c) =>
		c.json(
			hub.db.all<{ id: string; title: string; updated_at: string }>(
				"SELECT id, title, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 200",
			),
		),
	);
