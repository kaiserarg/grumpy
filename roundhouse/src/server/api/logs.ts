import { Hono } from "hono";
import { LogChoice, LogSource } from "../../shared/logs.ts";
import type { Hub } from "../hub.ts";
import { chooseLogs, forgetLogs, logStates } from "../quota/logs.ts";
import { body } from "./check.ts";

export const logRoutes = (hub: Hub) =>
	new Hono()
		.get("/", (c) => c.json(logStates(hub)))
		.patch("/", body(LogChoice), (c) => {
			chooseLogs(hub, c.req.valid("json"));
			return c.json(logStates(hub));
		})
		.delete("/:source", async (c) => {
			const source = LogSource.safeParse(c.req.param("source"));
			if (!source.success) return c.json({ error: "There is no such log." }, 404);
			await forgetLogs(hub, source.data);
			return c.json(logStates(hub));
		});
