import { z } from "zod";

export const TaskState = z.enum(["idea", "ready", "working", "review", "landed"]);
export type TaskState = z.infer<typeof TaskState>;
export const stateNames: Record<TaskState, string> = {
	idea: "Ideas",
	ready: "Ready",
	working: "Working",
	review: "Review",
	landed: "Landed",
};
export const WorkerName = z.enum(["hub", "claude-code", "codex"]);
export type WorkerName = z.infer<typeof WorkerName>;
export const workerNames: Record<WorkerName, string> = {
	hub: "Roundhouse",
	"claude-code": "Claude Code",
	codex: "Codex",
};
/** 1 first, 2 normal, 3 whenever. It decides where a task starts in its column; after that the order is a person's. */
export const Priority = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type Priority = z.infer<typeof Priority>;

const command = z.string().max(2000);
const title = z.string().trim().min(1, "Say what the task is.").max(200);

export const ProjectEdit = z.object({
	name: z.string().trim().min(1).max(80),
	target: z.string().trim().min(1).max(200),
	/** Shell commands that must pass before anything lands. Run in the sandbox. Empty: nothing is checked. */
	checks: command,
	/** Run once in each new worktree, such as "pnpm install". May use the network. */
	setup: command,
	/** What every agent on the project is told. */
	brief: z.string().max(20_000),
	/** How many may work at once. 0: paused. */
	agents: z.number().int().min(0).max(8),
	worker: WorkerName,
	model: z.string().max(200),
	/** A person looks before anything lands. */
	review: z.boolean(),
	/** Agents' commands and checks may use the network. */
	network: z.boolean(),
	checkMinutes: z.number().int().min(1).max(240),
});
export type ProjectEdit = z.infer<typeof ProjectEdit>;
export const ProjectPatch = ProjectEdit.partial();
export type ProjectPatch = z.infer<typeof ProjectPatch>;
export const NewProject = ProjectEdit.partial().extend({
	path: z.string().trim().min(1).max(4096),
	/** Make the folder and a git repository in it. */
	create: z.boolean().optional(),
});
export type NewProject = z.infer<typeof NewProject>;
export type Project = ProjectEdit & {
	id: string;
	path: string;
	createdAt: string;
	/** Something a person should know: their folder has changes, so main waits beside it. */
	note: string | null;
	/** Why no agent takes a task although there is room: no model that can call tools, say. */
	idle: string | null;
	counts: Record<TaskState, number>;
	/** Tasks that wait for a person: to review, stuck, or with a command to allow. */
	needsYou: number;
};

/** What a folder looks like before it is added. `problem` says why it can't be. */
export type Look = {
	path: string;
	name: string;
	exists: boolean;
	repository: boolean;
	target: string;
	branches: string[];
	/** Suggestions from what is in the repository. A person confirms them, because they run commands. */
	checks: string;
	setup: string;
	/** Where the suggestions come from: "package.json". */
	from: string | null;
	clean: boolean;
	problem: string | null;
};

export const NewTask = z.object({
	title,
	doneWhen: z.string().max(20_000).default(""),
	state: z.enum(["idea", "ready"]).default("ready"),
	priority: Priority.default(2),
	/** Ids of tasks that must land first. */
	needs: z.array(z.number().int()).max(50).default([]),
	worker: WorkerName.nullable().default(null),
	model: z.string().max(200).nullable().default(null),
});
export type NewTask = z.input<typeof NewTask>;
export const TaskPatch = z
	.object({
		title,
		doneWhen: z.string().max(20_000),
		priority: Priority,
		needs: z.array(z.number().int()).max(50),
		worker: WorkerName.nullable(),
		model: z.string().max(200).nullable(),
	})
	.partial();
export type TaskPatch = z.infer<typeof TaskPatch>;
export const Move = z.object({
	state: TaskState,
	/** The task it goes in front of; null: last. Left out: where it is, or first come first served in a new column. */
	before: z.number().int().nullable().optional(),
});
export type Move = z.infer<typeof Move>;

/** From "Split this". `needs` are positions in the same list, because the tasks don't exist yet. */
export const Proposed = z.object({
	title,
	doneWhen: z.string().max(20_000),
	needs: z.array(z.number().int().min(0)).max(50),
	priority: Priority,
});
export type Proposed = z.infer<typeof Proposed>;
export const ProposedList = z.object({
	state: z.enum(["idea", "ready"]).default("ready"),
	tasks: z.array(Proposed).min(1).max(50),
});

export type LandingState = "waiting" | "checking" | "passed" | "landed" | "failed" | "stopped";
export type Landing = {
	id: number;
	task: number | null;
	run: string | null;
	/** False: it is only checked, and then waits for a person's look. */
	land: boolean;
	state: LandingState;
	reason: "conflict" | "setup" | "checks" | "time" | "git" | null;
	note: string | null;
	sha: string | null;
	createdAt: string;
	startedAt: string | null;
	endedAt: string | null;
};

export type RunResult = "done" | "stuck" | "failed" | "stopped" | "lost";
export type Run = {
	id: string;
	task: number;
	agent: string;
	worker: WorkerName;
	model: string | null;
	startedAt: string;
	endedAt: string | null;
	result: RunResult | null;
	/** The agent's summary, its question, or what went wrong. */
	note: string | null;
	tokens: number;
	cost: number;
};

export type Task = {
	id: number;
	project: string;
	number: number;
	title: string;
	doneWhen: string;
	state: TaskState;
	priority: Priority;
	rank: number;
	/** Why no agent will take it until a person steps in. */
	stuck: string | null;
	worker: WorkerName | null;
	model: string | null;
	branch: string | null;
	landedSha: string | null;
	/** Ids of the tasks it needs. */
	needs: number[];
	/** The ones of them that haven't landed. */
	waitsFor: number[];
	/** "person", or the agent that added it. */
	madeBy: string;
	createdAt: string;
	updatedAt: string;
	/** It broke, and is tried again at this time. */
	retryAt: string | null;
	/** Who is on it now, with the last thing it did in one line. */
	run: (Run & { last: string | null }) | null;
	/** Its newest trip through the checks. */
	landing: Landing | null;
	/** Commands that wait for a yes. */
	approvals: number;
	/** Of all its runs together. */
	tokens: number;
	cost: number;
};
export type TaskMessage = { id: number; from: string; to: string | null; text: string; at: string };
export type TaskDetail = { task: Task; runs: Run[]; landings: Landing[]; messages: TaskMessage[] };

/** Something that happened in a run. Kept in run_events, except `delta`, which is only sent to open pages. */
export type Step =
	/** A whole message by the agent. */
	| { type: "said"; text: string }
	| { type: "thinking"; text: string }
	/** Text as it is written, of the `said`, `thinking` or tool output (`of` is the tool's id) that follows. */
	| { type: "delta"; of: string; text: string }
	/** `title` in one line for a person: "Read src/app.ts", or the command itself. */
	| {
			type: "tool";
			id: string;
			kind: "read" | "edit" | "command" | "memory" | "other";
			title: string;
			input?: unknown;
	  }
	| { type: "tool_done"; id: string; ok: boolean; output: string; code?: number }
	/** A change to one file, as a unified diff. */
	| { type: "edit"; id?: string; path: string; diff: string }
	| { type: "model"; model: string; why?: string }
	/** Added to the run's totals, so give what is new, not the sum so far. */
	| { type: "usage"; tokens: number; cost: number }
	/** What the worker needs to go on after a restart. Kept with the run, given back as `run.session`. */
	| { type: "session"; id: string }
	| { type: "approval"; id: string; command: string; why?: string }
	/** From a person or a peer to the agent. */
	| { type: "message"; from: string; text: string }
	/** From the hub: "Setting up", "Continues where it stopped". */
	| { type: "note"; text: string };
export type StepRow = { id: number; run: string; at: string; step: Step };

export type DiffFile = {
	path: string;
	/** For a rename. */
	from: string | null;
	status: "added" | "changed" | "deleted" | "renamed";
	added: number;
	removed: number;
	binary: boolean;
	/** Unified, without the file header. Null when it is too large to send with the rest: ask for the file. */
	patch: string | null;
};
export type Diff = { base: string; head: string; files: DiffFile[] };

/** Why a person can't move a task there, or null when they can. The board and the server ask the same question. */
export function whyNot(task: Pick<Task, "state" | "branch" | "landing">, to: TaskState): string | null {
	if (task.state === to) return null;
	if (task.state === "landed") return "It has landed. Add a new task to change it again.";
	if (to === "working") return "Agents take tasks from Ready by themselves.";
	if (to === "review") return "It gets here when an agent says it is done.";
	if (to === "landed") {
		if (task.state === "working") return "An agent is still on it.";
		if (task.state === "review") {
			return task.landing?.state === "passed" ? null : "Its checks haven't passed yet.";
		}
		if (task.branch) return "An agent has started on it. Let it finish, or delete the task.";
	}
	return null;
}

/** What a step says in one line, for a card. Null for steps that aren't worth one. */
export function stepLine(step: Step): string | null {
	const first = (text: string) => text.trim().split("\n", 1)[0]!.slice(0, 200) || null;
	if (step.type === "tool") return first(step.title);
	if (step.type === "said" || step.type === "note") return first(step.text);
	if (step.type === "edit") return `Changed ${step.path}`;
	if (step.type === "approval") return first(`Wants to run ${step.command}`);
	return null;
}
