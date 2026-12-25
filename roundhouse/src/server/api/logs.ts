import { Hono } from "hono";
import { LogChoice, LogSource, type Tool } from "../../shared/logs.ts";
import { missing as claudeCode } from "../agents/claude-code.ts";
import { missing as codex } from "../agents/codex.ts";
import type { Hub } from "../hub.ts";
import { chooseLogs, forgetLogs, logStates } from "../quota/logs.ts";
import { body } from "./check.ts";

const programs = { "claude-code": claudeCode, codex };
const tools = (hub: Hub): Promise<Tool[]> =>
	Promise.all(logStates(hub).map(async (log) => ({ ...log, missing: await programs[log.source]() })));

export const logRoutes = (hub: Hub) =>
	new Hono()
		.get("/", async (c) => c.json(await tools(hub)))
		.patch("/", body(LogChoice), async (c) => {
			chooseLogs(hub, c.req.valid("json"));
			return c.json(await tools(hub));
		})
		.delete("/:source", async (c) => {
			const source = LogSource.safeParse(c.req.param("source"));
			if (!source.success) return c.json({ error: "There is no such log." }, 404);
			await forgetLogs(hub, source.data);
			return c.json(await tools(hub));
		});
