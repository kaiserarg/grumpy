import { Hono } from "hono";
import { NewRepeat, RepeatEdit } from "../../shared/repeats.ts";
import { addRepeat, editRepeat, removeRepeat, repeatNow, repeats } from "../board/repeats.ts";
import { Refused } from "../board/store.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

export const repeatRoutes = (hub: Hub) => {
	const routes = new Hono()
		.get("/of/:project", (c) => c.json({ repeats: repeats(hub, c.req.param("project")) }))
		.post("/of/:project", body(NewRepeat), (c) =>
			c.json(addRepeat(hub, c.req.param("project"), c.req.valid("json")), 201),
		)
		.patch("/:id", body(RepeatEdit), (c) =>
			c.json(editRepeat(hub, Number(c.req.param("id")), c.req.valid("json"))),
		)
		.post("/:id/now", (c) => c.json(repeatNow(hub, Number(c.req.param("id")))))
		.delete("/:id", (c) => {
			removeRepeat(hub, Number(c.req.param("id")));
			return c.json({ ok: true });
		});
	routes.onError((error, c) => {
		if (error instanceof Refused) return c.json({ error: error.message }, error.status);
		throw error;
	});
	return routes;
};
