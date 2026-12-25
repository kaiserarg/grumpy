import { Hono } from "hono";
import { AppChange, NewApp } from "../../shared/apps.ts";
import { addApp, apps, changeApp, removeApp, renewKey } from "../gateway/keys.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

const gone = { error: "That app was removed already." };

export const appRoutes = (hub: Hub) =>
	new Hono()
		.get("/", (c) => c.json(apps(hub)))
		.post("/", body(NewApp), (c) => c.json(addApp(hub, c.req.valid("json")), 201))
		.patch("/:id", body(AppChange), (c) => {
			const app = changeApp(hub, c.req.param("id"), c.req.valid("json"));
			return app ? c.json(app) : c.json(gone, 404);
		})
		.post("/:id/key", (c) => {
			const made = renewKey(hub, c.req.param("id"));
			return made ? c.json(made) : c.json(gone, 404);
		})
		.delete("/:id", (c) => (removeApp(hub, c.req.param("id")) ? c.json({ ok: true }) : c.json(gone, 404)));
