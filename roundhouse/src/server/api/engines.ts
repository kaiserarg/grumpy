import { Hono } from "hono";
import { EngineChange, NewEngine } from "../../shared/engine.ts";
import { cancel, readLog, requestBuild, requestRelease, requestTrial } from "../engines/build.ts";
import { buildRow, EngineProblem, engineRow, goBack, promote, removeBuild, tidy } from "../engines/builds.ts";
import { addEngine, changeEngine, overview, removeEngine } from "../engines/follow.ts";
import { check } from "../engines/upstream.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

export const engineRoutes = (hub: Hub) => {
	/** What is new is counted from the build in use. The answer doesn't wait for upstream. */
	const switched = (engine: string) => {
		tidy(hub, engine);
		void check(hub, engine);
	};
	const routes = new Hono()
		.get("/", async (c) => c.json(await overview(hub)))
		.post("/", body(NewEngine), async (c) => c.json({ id: await addEngine(hub, c.req.valid("json")) }, 201))
		.patch("/:id", body(EngineChange), async (c) => {
			await changeEngine(hub, c.req.param("id"), c.req.valid("json"));
			return c.json({ ok: true });
		})
		.delete("/:id", (c) => {
			removeEngine(hub, c.req.param("id"));
			return c.json({ ok: true });
		})
		.post("/:id/check", async (c) => {
			engineRow(hub, c.req.param("id"));
			await check(hub, c.req.param("id"));
			return c.json({ ok: true });
		})
		/** Builds the newest commit from source. */
		.post("/:id/build", async (c) => c.json({ id: await requestBuild(hub, c.req.param("id")) }, 202))
		/** Downloads the project's own release. */
		.post("/:id/release", async (c) => c.json({ id: await requestRelease(hub, c.req.param("id")) }, 202))
		/** Uses the build before again. */
		.post("/:id/back", (c) => {
			goBack(hub, c.req.param("id"));
			void check(hub, c.req.param("id"));
			return c.json({ ok: true });
		})
		.get("/builds/:id/log", (c) => c.json({ log: readLog(hub, c.req.param("id")) }))
		.post("/builds/:id/cancel", (c) => {
			cancel(hub, c.req.param("id"));
			return c.json({ ok: true });
		})
		.post("/builds/:id/try", (c) => {
			requestTrial(hub, c.req.param("id"));
			return c.json({ ok: true }, 202);
		})
		.post("/builds/:id/promote", (c) => {
			promote(hub, c.req.param("id"));
			switched(buildRow(hub, c.req.param("id")).engine);
			return c.json({ ok: true });
		})
		.delete("/builds/:id", (c) => {
			removeBuild(hub, c.req.param("id"));
			return c.json({ ok: true });
		});
	routes.onError((error, c) => {
		if (error instanceof EngineProblem) return c.json({ error: error.message }, error.status);
		throw error;
	});
	return routes;
};
