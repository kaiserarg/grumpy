import { Hono } from "hono";
import type { Hub } from "../hub.ts";
import { models, providers } from "../providers/models.ts";

export const modelRoutes = (hub: Hub) =>
	new Hono().get("/", (c) => c.json({ providers: providers(hub), models: models(hub) }));
