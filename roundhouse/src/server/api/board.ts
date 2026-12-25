import { type Context, Hono } from "hono";
import { z } from "zod";
import {
	Move,
	NewProject,
	NewTask,
	ProjectPatch,
	ProposedList,
	TaskPatch,
	WorkerName,
} from "../../shared/board.ts";
import { boardOf } from "../board/board.ts";
import { taskDiff } from "../board/diff.ts";
import { GitError } from "../board/git.ts";
import { checkTarget, create, folders, look } from "../board/look.ts";
import { split } from "../board/split.ts";
import {
	addMend,
	addProject,
	addTask,
	commandsOf,
	detailOf,
	editProject,
	editTask,
	type LandingRow,
	landing,
	projectBy,
	projects,
	Refused,
	steps,
	taskBy,
	taskNumber,
	tasks,
} from "../board/store.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

const number = (c: Context, name = "id") => {
	const value = Number(c.req.param(name));
	if (!Number.isSafeInteger(value) || value < 1) throw new Refused("There is no such thing here.", 404);
	return value;
};
const Note = z.object({ note: z.string().max(20_000).default("") });

export const boardRoutes = (hub: Hub) => {
	const board = boardOf(hub);
	const one = (id: string) => projectBy(hub, id, board.idle);
	const routes = new Hono()
		.get("/", (c) => {
			const all = projects(hub, board.idle);
			return c.json({ projects: all, needsYou: all.reduce((sum, project) => sum + project.needsYou, 0) });
		})
		.get("/folders", (c) => c.json({ folders: folders(c.req.query("q") ?? "") }))
		.post("/look", body(z.object({ path: z.string().min(1).max(4096) })), async (c) =>
			c.json(await look(hub, c.req.valid("json").path)),
		)
		.post("/projects", body(NewProject), async (c) => {
			const { path, create: make, runsItsPrograms, ...edit } = c.req.valid("json");
			let found = await look(hub, path);
			if (!found.problem && !found.repository) {
				if (!make)
					throw new Refused(found.exists ? "This folder is empty." : "This folder doesn't exist.", 400);
				await create(path);
				found = await look(hub, path);
			}
			if (found.problem) throw new Refused(found.problem, 400);
			if (found.programs.length && !runsItsPrograms)
				throw new Refused(
					`This repository's git settings start programs on your machine: ${found.programs.map(({ name }) => name).join(", ")}. Say yes to that first.`,
				);
			const target = edit.target ?? found.target;
			await checkTarget(found.path, target);
			const project = addProject(hub, found.path, { ...edit, target });
			await board.tryCommands(project.id);
			return c.json(one(project.id), 201);
		})
		.get("/projects/:project", (c) => {
			const id = c.req.param("project");
			return c.json({ project: one(id), tasks: tasks(hub, id) });
		})
		.patch("/projects/:project", body(ProjectPatch), async (c) => {
			const id = c.req.param("project");
			const patch = c.req.valid("json");
			const before = one(id);
			const { path, target } = before;
			if (patch.target !== undefined && patch.target !== target) {
				await checkTarget(path, patch.target);
				if (
					hub.db.get("SELECT 1 FROM tasks WHERE project = ? AND branch IS NOT NULL AND state <> 'landed'", id)
				) {
					throw new Refused("Some tasks have started from the old branch. Land or delete them first.");
				}
			}
			editProject(hub, id, patch);
			if (commandsOf(one(id)) !== commandsOf(before) || one(id).target !== target)
				await board.tryCommands(id);
			board.kick();
			return c.json(one(id));
		})
		.delete("/projects/:project", async (c) => {
			await board.removeProject(c.req.param("project"));
			return c.json({ ok: true });
		})
		.get("/projects/:project/workers", async (c) => {
			const project = one(c.req.param("project"));
			const all = WorkerName.options.map(async (name) => {
				const worker = hub.workers[name];
				return {
					name,
					missing: worker ? await worker.missing(hub, project) : "Not part of this version yet.",
				};
			});
			return c.json({ workers: await Promise.all(all) });
		})
		.post("/projects/:project/check", async (c) => {
			await board.tryCommands(c.req.param("project"));
			return c.json(one(c.req.param("project")));
		})
		.post("/projects/:project/mend", (c) => {
			const task = addMend(hub, c.req.param("project"));
			board.kick();
			return c.json(task, 201);
		})
		.post("/projects/:project/stop", async (c) => {
			await board.stopAll(c.req.param("project"));
			return c.json(one(c.req.param("project")));
		})
		.post("/projects/:project/tasks", body(NewTask), (c) => {
			const task = addTask(hub, c.req.param("project"), c.req.valid("json"));
			board.kick();
			return c.json(task, 201);
		})
		.post("/projects/:project/tasks/list", body(ProposedList), (c) => {
			const { state, tasks: list } = c.req.valid("json");
			const project = c.req.param("project");
			// Added as given, then tied together: a task may need one further down.
			const ids = hub.db.tx(() => {
				const made = list.map(({ needs: _, ...task }) => addTask(hub, project, { ...task, state }).id);
				for (const [index, { needs }] of list.entries()) {
					if (needs.some((need) => need >= made.length))
						throw new Refused("A task waits for one that isn't in the list.", 400);
					if (needs.length) editTask(hub, made[index]!, { needs: needs.map((need) => made[need]!) });
				}
				return made;
			});
			board.kick();
			return c.json(
				ids.map((id) => taskBy(hub, id)),
				201,
			);
		})
		.post(
			"/projects/:project/split",
			body(z.object({ goal: z.string().trim().min(1).max(20_000) })),
			async (c) =>
				c.json({
					tasks: await split(hub, c.req.param("project"), c.req.valid("json").goal, c.req.raw.signal),
				}),
		)
		.get("/projects/:project/tasks/:number", (c) => {
			const task = taskNumber(hub, c.req.param("project"), number(c, "number"));
			return c.json(detailOf(hub, task));
		})
		.patch("/tasks/:id", body(TaskPatch), (c) => {
			editTask(hub, number(c), c.req.valid("json"));
			board.kick();
			return c.json(taskBy(hub, number(c)));
		})
		.delete("/tasks/:id", async (c) => c.json(await board.remove(number(c))))
		.post("/tasks/:id/move", body(Move), async (c) => {
			await board.move(number(c), c.req.valid("json"));
			return c.json(taskBy(hub, number(c)));
		})
		.post("/tasks/:id/land", (c) => {
			board.approve(number(c));
			return c.json(taskBy(hub, number(c)));
		})
		.post("/tasks/:id/back", body(Note), async (c) => {
			await board.sendBack(number(c), c.req.valid("json").note);
			return c.json(taskBy(hub, number(c)));
		})
		.post("/tasks/:id/stop", async (c) => {
			await board.stop(number(c));
			return c.json(taskBy(hub, number(c)));
		})
		.post("/tasks/:id/resume", body(Note), (c) => {
			board.resume(number(c), c.req.valid("json").note);
			return c.json(taskBy(hub, number(c)));
		})
		.post("/tasks/:id/message", body(z.object({ text: z.string().trim().min(1).max(20_000) })), (c) => {
			board.message(number(c), "person", c.req.valid("json").text);
			return c.json({ ok: true });
		})
		.get("/tasks/:id/diff", async (c) => c.json(await taskDiff(hub, number(c), c.req.query("file"))))
		.get("/runs/:run/steps", (c) => {
			const after = Math.max(0, Number(c.req.query("after")) || 0);
			const limit = Math.min(5000, Math.max(1, Number(c.req.query("limit")) || 1000));
			return c.json(steps(hub, c.req.param("run"), after, limit));
		})
		.get("/landings/:id", (c) => {
			const row = hub.db.get<LandingRow>("SELECT * FROM landings WHERE id = ?", number(c));
			if (!row) throw new Refused("There is no such landing.", 404);
			return c.json({ ...landing(row), output: row.output });
		});
	routes.onError((error, c) => {
		if (error instanceof Refused) return c.json({ error: error.message }, error.status);
		if (error instanceof GitError) return c.json({ error: error.message.slice(0, 1000) }, 409);
		throw error;
	});
	return routes;
};
