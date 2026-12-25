import { Hono } from "hono";
import { validator } from "hono/validator";
import { Question } from "../../shared/views.ts";
import type { Hub } from "../hub.ts";
import { memoryOf, projects } from "../memory/memories.ts";
import { again, ask, list, rowOf, stop, viewOf } from "../views/views.ts";

class Refused extends Error {
	readonly status: 400 | 404;
	constructor(message: string, status: 400 | 404 = 400) {
		super(message);
		this.status = status;
	}
}
const NOTHING = "Nothing is known about this project yet, so there is nothing to answer from.";

export const viewRoutes = (hub: Hub) => {
	const at = async (id: string) => {
		const project = projects(hub).find((one) => one.id === id);
		if (!project) throw new Refused("There is no such project.", 404);
		const memory = await memoryOf(hub, project).catch((error: Error) => {
			throw new Refused(error.message);
		});
		return { project, memory };
	};
	const row = (project: string, id: string) => {
		const found = rowOf(hub, project, id);
		if (!found) throw new Refused("That view isn't here any more.", 404);
		return found;
	};
	const question = validator("json", (value) => {
		const input = Question.safeParse(value);
		if (!input.success) throw new Refused(input.error.issues[0]!.message);
		return input.data;
	});

	const routes = new Hono()
		.get("/:project", async (c) => {
			const { project, memory } = await at(c.req.param("project"));
			return c.json(await list(hub, project.id, memory));
		})
		.post("/:project", question, async (c) => {
			const { project, memory } = await at(c.req.param("project"));
			const id = await ask(hub, project, c.req.valid("json"), memory);
			if (!id) throw new Refused(NOTHING);
			return c.json({ id });
		})
		.get("/:project/:view", async (c) => {
			const { project, memory } = await at(c.req.param("project"));
			// Null, not an error: whoever has it open hears that it is gone.
			const found = rowOf(hub, project.id, c.req.param("view"));
			return c.json(found ? await viewOf(hub, found, memory) : null);
		})
		.post("/:project/:view/refresh", async (c) => {
			const { project, memory } = await at(c.req.param("project"));
			if (!(await again(hub, project, row(project.id, c.req.param("view")), memory)))
				throw new Refused(NOTHING);
			return c.json({ ok: true });
		})
		.post("/:project/:view/stop", (c) => {
			stop(hub, row(c.req.param("project"), c.req.param("view")).id);
			return c.json({ ok: true });
		})
		.post("/:project/:view/save", (c) => {
			const { id } = row(c.req.param("project"), c.req.param("view"));
			hub.db.run("UPDATE views SET saved = 1 WHERE id = ?", id);
			hub.bus.tell("views", id);
			return c.json({ ok: true });
		})
		.delete("/:project/:view", (c) => {
			const { id } = row(c.req.param("project"), c.req.param("view"));
			stop(hub, id);
			hub.db.run("DELETE FROM views WHERE id = ?", id);
			hub.bus.tell("views", id);
			return c.json({ ok: true });
		});
	routes.onError((error, c) => {
		if (error instanceof Refused) return c.json({ error: error.message }, error.status);
		throw error;
	});
	return routes;
};
