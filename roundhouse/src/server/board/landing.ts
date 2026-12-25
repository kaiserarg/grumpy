// The way onto the target branch: one at a time per project. Merge, check the merged result, then move the branch.
import { join } from "node:path";
import type { Landing } from "../../shared/board.ts";
import { run } from "../agents/sandbox.ts";
import type { Hub } from "../hub.ts";
import { memoryOf } from "../memory/memories.ts";
import { branchSha, commonDir, contains, git, sha, treeAt } from "./git.ts";
import {
	commandsOf,
	type LandingRow,
	noteProject,
	projectBy,
	type TaskRow,
	taskRow,
	trialOf,
} from "./store.ts";
import {
	headOf,
	type Line,
	line,
	mergeIn,
	openTree,
	ownBranch,
	publish,
	resetTree,
	treePath,
} from "./worktrees.ts";

export type Outcome =
	| { state: "passed"; sha: string }
	| { state: "landed"; sha: string }
	| { state: "failed"; reason: NonNullable<Landing["reason"]>; feedback: string }
	/** The hub is closing, or a person stopped it. */
	| { state: "stopped" };

const kept = 200_000;
const tail = (text: string, size = 6000) => (text.length > size ? `[...]\n${text.slice(-size)}` : text);

/** Takes one landing to its end. Writes its row; what it means for the task is up to the board. */
export async function land(hub: Hub, id: number, signal: AbortSignal): Promise<Outcome> {
	const row = hub.db.get<LandingRow>("SELECT * FROM landings WHERE id = ?", id)!;
	const project = projectBy(hub, row.project);
	const task = row.task === null ? null : taskRow(hub, row.task);
	/** Only the commands, on the target as it is: do they work on this machine at all? */
	const trial = !task && !row.land;
	const tell = (data: object = {}) => hub.bus.tell("landings", id, { task: row.task, ...data });

	// The row gets the output every second, not with every line. Pages hear each line at once.
	let output = "";
	let saved = "";
	const save = () => {
		if (output === saved) return;
		hub.db.run("UPDATE landings SET output = ? WHERE id = ?", output, id);
		saved = output;
	};
	const write = (text: string) => {
		output += text;
		if (output.length > kept * 1.5) {
			output = `${output.slice(0, kept / 4)}\n[... left out ...]\n${output.slice(-kept / 2)}`;
		}
		tell({ text });
	};
	const saver = setInterval(() => {
		try {
			save();
		} catch {
			// A full disk, say. Thrown from here it would end the hub; finish() tries again and is heard.
		}
	}, 1000);
	hub.db.run(
		"UPDATE landings SET state = 'checking', output = '', started_at = ? WHERE id = ?",
		hub.now().toISOString(),
		id,
	);
	tell();

	const finish = (
		outcome: Outcome,
		more: { note?: string; onto?: string; head?: string; checks?: string } = {},
	) => {
		clearInterval(saver);
		save();
		hub.db.run(
			`UPDATE landings SET state = ?, reason = ?, sha = ?, note = ?, onto = ?, head = ?, checks = ?, ended_at = ? WHERE id = ?`,
			outcome.state,
			outcome.state === "failed" ? outcome.reason : null,
			"sha" in outcome ? outcome.sha : null,
			more.note ?? null,
			more.onto ?? null,
			more.head ?? null,
			more.checks ?? null,
			hub.now().toISOString(),
			id,
		);
		tell();
		return outcome;
	};

	try {
		// The person may commit while we check. Then what we checked isn't what main would become: once more.
		for (let turn = 0; turn < 10; turn++) {
			if (signal.aborted) return finish({ state: "stopped" });
			const now = await line(project);
			const head = task ? await headOfTask(hub, project, task, now.tip) : now.target;
			if (!head)
				throw new Error(
					`The branch ${task?.branch} is gone, and so are its files. Resume to have it done again.`,
				);
			const checks = commandsOf(project);
			const about = { onto: now.tip, head, checks };

			if (!trial && !now.apart && (await contains(project.path, now.tip, head))) {
				// Nothing new in it, or it got there just before the hub was stopped.
				if (row.land) await settle(hub, project, now);
				const note = "There is nothing new to land.";
				return finish({ state: row.land ? "landed" : "passed", sha: now.tip }, { ...about, note });
			}

			let merged = trial ? null : await reusable(hub, project.path, row, about);
			if (merged) write("These exact files passed the checks before.\n");
			else {
				const path = treePath(hub, project.id, "landing");
				const tree = await openTree(project, path, { detached: now.tip });
				await resetTree(tree, now.tip);
				const message = task
					? `${task.title}\n\nTask #${task.number}`
					: `Join ${project.target} with finished work`;
				for (const [commit, text] of trial
					? []
					: [
							// Unless the agent joined the two already: then its way of doing that counts.
							...(now.apart && task && !(await contains(project.path, head, now.target))
								? [[now.target, `Merge ${project.target}`] as const]
								: []),
							[head, message] as const,
						]) {
					const files = await mergeIn(tree, commit, text, "Board");
					if (files.length) {
						await resetTree(tree, now.tip);
						const names = files.join("\n");
						write(`Conflicts with ${project.target} in:\n${names}\n`);
						const feedback = `Your work conflicts with what landed on ${project.target} meanwhile, in:\n${names}`;
						return finish({ state: "failed", reason: "conflict", feedback }, about);
					}
				}
				merged = await headOf(tree);

				for (const [reason, command, network] of [
					["setup", project.setup, true],
					["checks", project.checks, project.network],
				] as const) {
					if (!command.trim()) continue;
					write(`$ ${command}\n`);
					const ran = await run(hub, {
						command,
						root: tree.path,
						cache: join(hub.home, "cache", project.id),
						network,
						timeoutMs: project.checkMinutes * 60_000,
						signal,
						onOutput: write,
						unsandboxed: true, // A person wrote these.
					});
					if (ran.ended === "stopped") return finish({ state: "stopped" });
					if (ran.ended === "exit" && ran.code === 0) continue;
					const how =
						ran.ended === "timeout"
							? `did not finish in ${project.checkMinutes} minutes`
							: `failed with exit code ${ran.code}`;
					write(`\n${reason === "setup" ? "Setup" : "The checks"} ${how}.\n`);
					const red = task && trialOf(hub, project.id, checks)?.state === "failed";
					const before = red
						? `\n\nThese commands failed on ${project.target} before your change too, so part of this may not be yours.`
						: "";
					const feedback = `Merged with the newest ${project.target}, \`${command}\` ${how}:\n\n${tail(ran.output)}${before}`;
					return finish(
						{ state: "failed", reason: ran.ended === "timeout" ? "time" : reason, feedback },
						about,
					);
				}
			}
			if (signal.aborted) return finish({ state: "stopped" });
			if (!row.land) {
				const note = project.checks.trim() ? undefined : "This project has no checks.";
				return finish({ state: "passed", sha: merged }, { ...about, note });
			}
			const moved = await publish(project, merged, now);
			if (moved === "again") {
				write(`${project.target} moved meanwhile. Merging again.\n`);
				continue;
			}
			noteProject(hub, project.id, moved === "moved" ? null : moved.waits);
			await remember(hub, project, now.tip, merged, task && String(task.number));
			return finish(
				{ state: "landed", sha: merged },
				{ ...about, note: moved === "moved" ? undefined : moved.waits },
			);
		}
		throw new Error(`${project.target} keeps moving, so nothing could land on it.`);
	} catch (error) {
		if (signal.aborted) return finish({ state: "stopped" });
		const text = error instanceof Error ? error.message : String(error);
		write(`${text}\n`);
		return finish({ state: "failed", reason: "git", feedback: text });
	} finally {
		clearInterval(saver);
	}
}

/** The end of a task's branch. If somebody deleted the branch, the worktree still knows where it was. */
async function headOfTask(hub: Hub, project: { id: string; path: string }, task: TaskRow, from: string) {
	if (!task.branch) return null;
	const head = await branchSha(project.path, task.branch);
	if (head) return head;
	const tree = treeAt(await commonDir(project.path), treePath(hub, project.id, task.number));
	if (!tree) return null;
	await ownBranch(tree, task.branch, from);
	return branchSha(project.path, task.branch);
}

/** The merge that a person looked at, if it is still what landing would make. */
async function reusable(
	hub: Hub,
	path: string,
	row: LandingRow,
	about: { onto: string; head: string; checks: string },
): Promise<string | null> {
	const before = hub.db.get<{ sha: string }>(
		`SELECT sha FROM landings WHERE task = ? AND state = 'passed' AND onto = ? AND head = ? AND checks = ? AND sha IS NOT NULL
			ORDER BY id DESC LIMIT 1`,
		row.task,
		about.onto,
		about.head,
		about.checks,
	);
	return before ? await sha(path, before.sha) : null;
}

/**
 * Finished work that waited beside the target moves onto it, once it can.
 * True: the person's own commits have to be joined with it first, which takes a landing of its own.
 */
export async function settle(
	hub: Hub,
	project: { id: string; path: string; target: string },
	now?: Line,
): Promise<boolean> {
	const from = now ?? (await line(project));
	if (from.apart) return true;
	if (from.tip === from.target) {
		noteProject(hub, project.id, null);
		return false;
	}
	const moved = await publish(project, from.tip, from);
	if (moved !== "again") noteProject(hub, project.id, moved === "moved" ? null : moved.waits);
	return false;
}

/** Crosstie hears which commits became which, so what was learned on the branch holds on the target. */
async function remember(
	hub: Hub,
	project: { id: string; name: string; path: string },
	from: string,
	to: string,
	task: string | null,
) {
	try {
		const commits = (
			await git(["rev-list", "--max-count=500", `${from}..${to}`], { in: project.path })
		).split("\n");
		const memory = await memoryOf(hub, project);
		await memory.landed(
			commits.filter((commit) => commit && commit !== to),
			to,
			{ agent: "board", trust: "agent", task: task ?? undefined },
		);
	} catch (error) {
		// The work has landed either way.
		console.error("Memory did not hear about a landing:", error instanceof Error ? error.message : error);
	}
	hub.bus.tell("memory");
}
