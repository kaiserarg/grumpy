// What a program outside the hub may do with the board: read it, and add ideas. Whatever starts, steers, approves or
// lands work stays with a person, because an agent acts on what a task says.
import { z } from "zod";
import { Priority, type Task, type TaskDetail } from "../../shared/board.ts";
import { stateNames } from "../../shared/task.ts";
import { boardOf } from "../board/board.ts";
import {
	addTask,
	editTask,
	landingsOf,
	messagesOf,
	projects,
	Refused,
	runsOf,
	taskNumber,
	tasks,
} from "../board/store.ts";
import type { Hub } from "../hub.ts";

/** Written on the task, so that a person sees where it came from. The ending keeps an app from passing as a person. */
export const madeBy = (app: string) => `${app} (app)`;

/** By its name, id or folder. With a single project it can be left out. */
export function projectOf(hub: Hub, wanted: string | undefined) {
	const all = projects(hub, boardOf(hub).idle);
	const known = all.map((project) => project.name).join(", ");
	if (!all.length)
		throw new Refused("There are no projects in the hub yet. A person adds them on the Board page.");
	if (!wanted) {
		if (all.length === 1) return all[0]!;
		throw new Refused(`Say which project: ${known}.`, 400);
	}
	const lower = wanted.toLowerCase();
	const found = all.filter(
		(project) =>
			project.id === wanted ||
			project.name.toLowerCase() === lower ||
			wanted === project.path ||
			wanted.startsWith(`${project.path}/`),
	);
	// Folders can lie in each other: the deepest is meant.
	const one = found.toSorted((a, b) => b.path.length - a.path.length)[0];
	if (!one) throw new Refused(`There is no project ${wanted.slice(0, 200)}. There are: ${known}.`, 404);
	return one;
}

const cut = (text: string, most: number) =>
	text.length > most ? `${text.slice(0, most)}\n(${text.length - most} more characters)` : text;

const line = (task: Task, byId: Map<number, Task>) => {
	const waits = task.waitsFor.map((id) => `#${byId.get(id)?.number ?? "?"}`).join(", ");
	return [
		`#${task.number} [${stateNames[task.state]}] ${task.title}`,
		task.priority === 1 && "first",
		task.priority === 3 && "whenever",
		waits && `waits for ${waits}`,
		task.run && `${task.run.agent} is on it`,
		task.stuck && `stuck: ${cut(task.stuck, 200)}`,
	]
		.filter(Boolean)
		.join("; ");
};

function whole({ task, runs, landings, messages }: TaskDetail, byId: Map<number, Task>): string {
	const landing = landings.at(-1);
	return [
		line(task, byId),
		`Added by ${task.madeBy}, ${task.createdAt.slice(0, 10)}.${task.branch ? ` Branch ${task.branch}.` : ""}${
			task.landedSha ? ` Landed as ${task.landedSha.slice(0, 9)}.` : ""
		}`,
		task.doneWhen && `Done when:\n${cut(task.doneWhen, 8000)}`,
		...runs
			.slice(-5)
			.map((run) => `${run.agent}: ${run.result ?? "working"}${run.note ? `. ${cut(run.note, 1500)}` : ""}`),
		landing && `Checks: ${landing.state}${landing.note ? `. ${cut(landing.note, 500)}` : ""}`,
		...messages.slice(-10).map((message) => `Message from ${message.from}: ${cut(message.text, 1000)}`),
	]
		.filter(Boolean)
		.join("\n\n");
}

export const project = z
	.string()
	.max(4096)
	.optional()
	.describe("Name or folder. Can be left out when there is only one.");
const number = z.number().int().min(1);

const Change = {
	title: z.string().trim().min(1).max(200).describe("One line that says what to do"),
	done_when: z.string().max(20_000).describe("How someone can tell that it is done, and what to know before"),
	priority: Priority.describe("1 first, 2 normal, 3 whenever"),
	needs: z.array(number).max(50).describe("Numbers of tasks that must land first"),
};

type TaskTool<S extends z.ZodType = z.ZodType> = {
	name: string;
	description: string;
	input: S;
	reads: boolean;
	run(hub: Hub, app: string, input: z.output<S>): string;
};
const tool = <S extends z.ZodType>(one: TaskTool<S>) => one as unknown as TaskTool;

const ids = (hub: Hub, project: string, numbers: number[]) =>
	numbers.map((one) => taskNumber(hub, project, one).id);

export const taskTools: TaskTool[] = [
	tool({
		name: "projects",
		description: "The projects in the hub, with their folders and how many tasks are where.",
		input: z.object({}),
		reads: true,
		run: (hub) =>
			projects(hub, boardOf(hub).idle)
				.map(({ name, path, counts }) => {
					const where = Object.entries(counts)
						.filter(([, count]) => count)
						.map(([state, count]) => `${count} ${stateNames[state as keyof typeof stateNames]}`);
					return `${name} (${path}): ${where.join(", ") || "no tasks"}`;
				})
				.join("\n") || "There are no projects yet. A person adds them on the Board page.",
	}),
	tool({
		name: "tasks",
		description:
			"Tasks on a project's board, in the order agents take them. Look here before adding one, or before starting something an agent may be on.",
		input: z.object({
			project,
			state: z
				.enum(["idea", "ready", "working", "review", "landed", "open"])
				.default("open")
				.describe("open: all that haven't landed"),
			search: z.string().max(200).optional().describe("Words in the title or in what done means"),
		}),
		reads: true,
		run(hub, _, { project, state, search }) {
			const { id, name } = projectOf(hub, project);
			const all = tasks(hub, id);
			const byId = new Map(all.map((task) => [task.id, task]));
			const words = search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
			const found = all.filter((task) => {
				const text = `${task.title} ${task.doneWhen}`.toLowerCase();
				return (
					(state === "open" ? task.state !== "landed" : task.state === state) &&
					words.every((word) => text.includes(word))
				);
			});
			if (!found.length) return `No such tasks in ${name}.`;
			const shown = state === "landed" ? found.slice(-100) : found.slice(0, 100);
			const more = found.length - shown.length;
			return `${shown.map((task) => line(task, byId)).join("\n")}${more ? `\n(${more} more. Search for words to narrow it.)` : ""}`;
		},
	}),
	tool({
		name: "task",
		description:
			"One task: what done means, who worked on it, what they said, and whether its checks passed.",
		input: z.object({ project, number }),
		reads: true,
		run(hub, _, { project, number }) {
			const { id } = projectOf(hub, project);
			const task = taskNumber(hub, id, number);
			return whole(
				{
					task,
					runs: runsOf(hub, task.id),
					landings: landingsOf(hub, task.id),
					messages: messagesOf(hub, task.id),
				},
				new Map(tasks(hub, id).map((one) => [one.id, one])),
			);
		},
	}),
	tool({
		name: "add_task",
		description:
			"Puts a task under Ideas on a project's board. A person decides whether an agent gets it. For work worth doing later or by someone else, not for your own next step. Write it so that somebody who wasn't here can do it.",
		input: z.object({
			project,
			title: Change.title,
			done_when: Change.done_when,
			priority: Change.priority.default(2),
			needs: Change.needs.default([]),
		}),
		reads: false,
		run(hub, app, input) {
			const { id, name } = projectOf(hub, input.project);
			const same = tasks(hub, id).find(
				(task) => task.state !== "landed" && task.title.toLowerCase() === input.title.toLowerCase(),
			);
			if (same) throw new Refused(`#${same.number} in ${name} is called that already.`);
			const task = addTask(
				hub,
				id,
				{
					title: input.title,
					doneWhen: input.done_when,
					state: "idea",
					priority: input.priority,
					needs: ids(hub, id, input.needs),
				},
				madeBy(app),
			);
			return `Added #${task.number} to the ideas of ${name}.`;
		},
	}),
	tool({
		name: "change_task",
		description: "Changes a task that you added, as long as it is still an idea.",
		input: z.object({
			project,
			number,
			title: Change.title.optional(),
			done_when: Change.done_when.optional(),
			priority: Change.priority.optional(),
			needs: Change.needs.optional(),
		}),
		reads: false,
		run(hub, app, input) {
			const { id } = projectOf(hub, input.project);
			const task = taskNumber(hub, id, input.number);
			if (task.madeBy !== madeBy(app) || task.state !== "idea")
				throw new Refused("Only a task that you added, and that is still an idea, can be changed from here.");
			editTask(hub, task.id, {
				title: input.title,
				doneWhen: input.done_when,
				priority: input.priority,
				needs: input.needs && ids(hub, id, input.needs),
			});
			return `Changed #${task.number}.`;
		},
	}),
];
