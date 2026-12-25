// Where a task is: its five stops, and its state in one lamp.
import type { Project, Task, TaskDetail } from "../../../shared/board.ts";
import { duration } from "../../lib/words.ts";
import type { State } from "../../ui/index.tsx";

export type Stop = {
	name: string;
	state: "done" | "now" | "bad" | "ahead";
	at: string | null;
	words: string;
};

const between = (from: string, to: string) => duration(new Date(to).getTime() - new Date(from).getTime());

export function stops({ task, runs, landings }: TaskDetail, project: Project, now: number): Stop[] {
	const inOrder = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	const last = inOrder.at(-1);
	const landing = [...landings].sort((a, b) => a.id - b.id).at(-1) ?? null;
	const landed = task.state === "landed";
	// Checks of an earlier try say nothing about the one that is going on.
	const checked = landing && landing.run === (last?.id ?? null) && !task.run ? landing : null;
	const ahead = (name: string, words = ""): Stop => ({ name, state: "ahead", at: null, words });

	const claimed: Stop = last
		? { name: "Claimed", state: "done", at: last.startedAt, words: last.agent }
		: ahead("Claimed", task.state === "idea" ? "Still an idea" : "Nobody yet");

	let building = ahead("Building");
	const tries = runs.length > 1 ? `, try ${runs.length}` : "";
	if (task.run) {
		const words = `${between(task.run.startedAt, new Date(now).toISOString())}${tries}`;
		building = { name: "Building", state: "now", at: null, words };
	} else if (last?.endedAt) {
		const took = `${between(last.startedAt, last.endedAt)}${tries}`;
		const ends = {
			done: "",
			stuck: "Stuck after ",
			failed: "Broke after ",
			stopped: "Stopped after ",
			lost: "Lost after ",
		};
		const good = last.result === "done" || last.result === null || landed;
		building = {
			name: "Building",
			state: good ? "done" : last.result === "stopped" ? "ahead" : "bad",
			at: last.endedAt,
			words: `${good ? "" : ends[last.result!]}${took}`,
		};
	}

	let checks = ahead("Checks", project.checks.trim() ? "" : "None set");
	if (checked) {
		const { state, reason, endedAt } = checked;
		const why = {
			conflict: "Doesn't merge",
			setup: "Setup failed",
			checks: "Failed",
			time: "Took too long",
			git: "Git failed",
		};
		if (state === "waiting") checks = { name: "Checks", state: "now", at: null, words: "In line" };
		else if (state === "checking") checks = { name: "Checks", state: "now", at: null, words: "Running" };
		else if (state === "failed") {
			checks = { name: "Checks", state: "bad", at: endedAt, words: reason ? why[reason] : "Failed" };
		} else if (state !== "stopped") {
			const words = project.checks.trim() ? "Passed" : "None set";
			checks = { name: "Checks", state: "done", at: endedAt, words };
		}
	}

	let review = ahead("Review", project.review ? "" : "Not asked for");
	if (landed) review = { ...review, state: "done" };
	else if (task.state === "review" && landing?.state === "passed") {
		review = { name: "Review", state: "now", at: null, words: "Waits for you" };
	}

	const end: Stop = landed
		? {
				name: "Landed",
				state: "done",
				at: landing?.endedAt ?? task.updatedAt,
				words: `${project.target}${task.landedSha ? `, ${task.landedSha.slice(0, 7)}` : ""}`,
			}
		: ahead("Landed", `On ${project.target}`);
	return [claimed, building, checks, review, end];
}

export function lampOf(task: Task, waitsFor: string): [State, string] {
	if (task.approvals) return ["look", "Asks to run a command"];
	if (task.stuck) return ["look", "Stuck"];
	if (task.state === "landed") return ["go", "Landed"];
	if (task.state === "working") return ["work", `${task.run?.agent ?? "An agent"} is on it`];
	if (task.state === "review") {
		if (task.landing?.state === "passed") return ["look", "Ready for your review"];
		return ["work", task.landing?.land ? "Landing" : "Checking"];
	}
	if (task.state === "idea") return ["idle", "An idea"];
	return [
		"idle",
		task.waitsFor.length ? `Waits for ${waitsFor}` : task.retryAt ? "Tries again soon" : "Ready",
	];
}
