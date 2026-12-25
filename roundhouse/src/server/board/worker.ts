// What does the work on a task: the hub's own agent, Claude Code, Codex, or a fake one in tests.
import type { Project, Step, Task, WorkerName } from "../../shared/board.ts";
import type { Hub } from "../hub.ts";

/** One attempt at a task. The board has claimed it, made the worktree and run the project's setup in it. */
export type Assignment = {
	/** runs.id */
	id: string;
	/** "Agent 2" */
	agent: string;
	project: Project;
	task: Task;
	/** Absolute. Everything is written here, on `branch`. No need to commit: the board commits what is there at the end. */
	worktree: string;
	branch: string;
	/** The commit the branch started from: `git diff base` is the work so far. */
	base: string;
	/** "auto" or a model's id. */
	model: string;
	/** Runs on this task before this one. */
	attempt: number;
	/** Times this work failed its checks or conflicted. From 2 on, ask the router for a higher tier. */
	returned: number;
	/** What the last run of this same worker gave as `session`, if any. */
	session: string | null;
	/** What to deal with first: the output of failed checks, files in conflict, a person's note, messages missed. */
	feedback: string | null;
	/** Aborted by stop() and when the hub closes. */
	signal: AbortSignal;
	/** Sends to other agents on the project: one by name, or null for all. Gives who heard it. */
	say?: (to: string | null, text: string) => string[];
	/** Writes to the transcript, tells open pages, and counts as a sign of life. */
	emit: (step: Step) => void;
	/** A sign of life. A run without one for 5 minutes is ended, so call it during long quiet commands and requests. */
	beat: () => void;
};

export type Ended =
	/** The work is ready to be checked and landed. `summary` is for the person who reviews it. */
	| { result: "done"; summary: string }
	/** It can't go on without a person. */
	| { result: "stuck"; why: string }
	/** It broke. Tried again up to 3 times, and not before `retryAt` (a quota that resets, say). */
	| { result: "failed"; why: string; retryAt?: string }
	/** It ended because `signal` was aborted. */
	| { result: "stopped" };

export type Working = {
	/** Never rejects for something expected. If it does, that counts as `failed`. */
	done: Promise<Ended>;
	/** Ends it soon, children included, and resolves when it has. `done` resolves too. */
	stop: () => Promise<void>;
	/** Something for the agent to read at its next step. */
	message: (from: string, text: string) => void;
};

export interface Worker {
	name: WorkerName;
	/** Null when it can work, else one sentence that says what is missing. Asked often: keep it quick. */
	missing: (hub: Hub, project: Project) => string | null | Promise<string | null>;
	start: (hub: Hub, run: Assignment) => Working;
}
