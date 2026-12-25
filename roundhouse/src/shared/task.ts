// The words and rules of the board that pages use too. Without zod, which pages leave out.
import type { Step, Task, TaskState, WorkerName } from "./board.ts";

export const stateNames: Record<TaskState, string> = {
	idea: "Ideas",
	ready: "Ready",
	working: "Working",
	review: "Review",
	landed: "Landed",
};
export const workerNames: Record<WorkerName, string> = {
	hub: "Roundhouse",
	"claude-code": "Claude Code",
	codex: "Codex",
};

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
