// A team of equals: free agents take the best ready task, and nobody hands out work.
// The database is the truth. What is in memory here is only how to reach the work that is running.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import type { Move, Project, Step } from "../../shared/board.ts";
import { workerNames } from "../../shared/task.ts";
import { run as runCommand } from "../agents/sandbox.ts";
import type { Hub } from "../hub.ts";
import { modeFor } from "../quota/mode.ts";
import { removeFolder } from "../remove.ts";
import { outcome } from "../router/learn.ts";
import { token } from "../secrets.ts";
import { branchSha, commonDir, contains, git, gitCode, type Tree, treeAt } from "./git.ts";
import { land, settle } from "./landing.ts";
import {
	claimable,
	commandsOf,
	place,
	projectBy,
	projects,
	Refused,
	type RunRow,
	reorder,
	set,
	stoppedByPerson,
	type TaskRow,
	taskBy,
	taskRow,
	told,
} from "./store.ts";
import { notNow } from "./when.ts";
import type { Ended, Working } from "./worker.ts";
import {
	branchName,
	closeTree,
	commitAll,
	conflicts,
	line,
	markSetUp,
	mergeIn,
	merging,
	openTree,
	ownBranch,
	setUpWith,
	treePath,
} from "./worktrees.ts";

const silence = 5 * 60_000;
/** One that still says something after this long goes round in circles. */
const longest = 6 * 60 * 60_000;
/** Broken runs, and trips back from the checks, before a person has to look. */
const maxFailures = 3;
const maxReturned = 4;

type Why = "person" | "shelved" | "deleted" | "silent" | "long" | "local";
type Live = {
	run: string;
	task: number;
	stop: AbortController;
	why?: Why;
	working?: Working;
	/** Messages that came before the worker started. */
	early: { from: string; text: string }[];
	over: Promise<void>;
};

const boards = new WeakMap<Hub, Board>();
export function boardOf(hub: Hub): Board {
	let board = boards.get(hub);
	if (!board) {
		board = new Board(hub);
		boards.set(hub, board);
	}
	return board;
}

/** Nothing about this project may leave the machine. */
const staysHere = (hub: Hub, project: string) =>
	modeFor(hub, { who: { type: "task", id: "", project } }) === "local";

export class Board {
	#hub: Hub;
	#live = new Map<string, Live>();
	#landing = new Map<string, { id: number; stop: AbortController; over: Promise<void> }>();
	#idle = new Map<string, string>();
	#lock: DatabaseSync | null = null;
	#elsewhere: string | null = null;
	#timer: NodeJS.Timeout | null = null;
	#started = false;
	#ticking = false;
	#again = false;
	#closed = false;

	constructor(hub: Hub) {
		this.#hub = hub;
		hub.onClose(() => this.#close());
	}

	/** Picks up where the last hub stopped, however it stopped, and begins to hand out places. */
	start() {
		if (this.#timer) return;
		const turn = () => {
			try {
				if (!this.#own()) return;
				if (!this.#started) this.#recover();
			} catch (error) {
				return console.error("The board:", error); // A full disk, say. The next turn tries again.
			}
			if (!this.#started) {
				this.#started = true;
				void this.#sweep().catch((error) => console.error("The board:", error));
			}
			this.kick();
		};
		// Switched to Local only: what works in the cloud stops now, not when it is done.
		this.#hub.bus.listen(({ topic }) => {
			if (this.#closed || (topic !== "settings" && topic !== "projects")) return;
			for (const { run } of this.#live.values()) {
				const row = this.#hub.db.get<{ worker: string; project: string }>(
					"SELECT r.worker, t.project FROM runs r JOIN tasks t ON t.id = r.task WHERE r.id = ?",
					run,
				);
				if (row && row.worker !== "hub" && staysHere(this.#hub, row.project)) void this.#stop(run, "local");
			}
		});
		this.#timer = setInterval(turn, 15_000);
		this.#timer.unref();
		turn();
	}

	/**
	 * Two hubs on the same data would each take the other's running work for abandoned, so the first one has it.
	 * The lock is SQLite's on a file of its own: the system lets go of it however a process ends.
	 */
	#own(): boolean {
		if (this.#lock) return true;
		mkdirSync(this.#hub.home, { recursive: true, mode: 0o700 });
		const lock = new DatabaseSync(join(this.#hub.home, "board.lock"));
		try {
			lock.exec("BEGIN EXCLUSIVE");
		} catch (error) {
			lock.close();
			if (!/locked|busy/i.test(String(error))) throw error;
			this.#elsewhere = "Another Roundhouse that is running on this machine has the board.";
			return false;
		}
		this.#lock = lock;
		this.#elsewhere = null;
		return true;
	}

	idle = (project: string) => this.#elsewhere ?? this.#idle.get(project) ?? null;

	/**
	 * What the database says is running, and isn't. All of it when this process has just taken the board over. Later
	 * only what could not be written down when it ended, because the disk was full or the database busy.
	 */
	#recover() {
		const { db } = this.#hub;
		const landing = new Set([...this.#landing.values()].map((one) => one.id));
		db.tx(() => {
			for (const row of db.all<{ id: string; task: number }>(
				"SELECT id, task FROM runs WHERE ended_at IS NULL",
			)) {
				if (this.#live.has(row.id)) continue;
				const why = this.#started ? "How it ended could not be saved." : "The hub stopped while it worked.";
				this.#endRun(row.id, "lost", why);
				if (taskRow(this.#hub, row.task).state === "working") place(this.#hub, row.task, "ready");
			}
			for (const { id } of db.all<{ id: number }>(
				"SELECT id FROM tasks WHERE state = 'working' AND id NOT IN (SELECT task FROM runs WHERE ended_at IS NULL)",
			))
				place(this.#hub, id, "ready");
			for (const { id } of db.all<{ id: number }>("SELECT id FROM landings WHERE state = 'checking'"))
				if (!landing.has(id))
					db.run("UPDATE landings SET state = 'waiting', started_at = NULL WHERE id = ?", id);
			// Stopped after a landing ended, and before its task heard.
			for (const row of db.all<{
				id: number;
				task: number;
				project: string;
				state: string;
				sha: string | null;
			}>(
				`SELECT l.id, l.task, l.project, l.state, l.sha FROM landings l JOIN tasks t ON t.id = l.task
					WHERE t.state = 'review' AND l.state NOT IN ('waiting', 'checking')
						AND l.id = (SELECT max(id) FROM landings WHERE task = t.id)`,
			)) {
				// While we run, a stopped one belongs to a person who is just sending the task back.
				if (this.#landing.has(row.project) || (this.#started && row.state === "stopped")) continue;
				if (row.state === "landed")
					place(this.#hub, row.task, "landed", { landed_sha: row.sha, stuck: null });
				else if (row.state !== "passed") db.run("UPDATE landings SET state = 'waiting' WHERE id = ?", row.id);
			}
		});
	}

	/** Worktrees of tasks that landed just before the hub was stopped. */
	async #sweep() {
		const hub = this.#hub;
		for (const { project, number, branch } of hub.db.all<TaskRow>(
			"SELECT * FROM tasks WHERE state = 'landed'",
		)) {
			const path = treePath(hub, project, number);
			const of = projectBy(hub, project);
			// The folder goes first, so the branch may be all that is left.
			const left = existsSync(path) || (branch && existsSync(of.path) && (await branchSha(of.path, branch)));
			if (left) await this.#tidy(of, path, branch);
		}
	}

	async #tidy(project: Project, path: string, branch: string | null) {
		await closeTree(project, path);
		if (branch && existsSync(project.path)) {
			await git(["branch", "--quiet", "-D", "--", branch], { in: project.path }).catch(() => {});
		}
	}

	async #close() {
		if (this.#timer) clearInterval(this.#timer);
		const all = [...this.#live.values(), ...this.#landing.values()].map((one) => one.over);
		await Promise.race([Promise.allSettled(all), wait(10_000, undefined, { ref: false })]);
		this.#closed = true;
		this.#lock?.close();
	}

	/** Something changed that may give an agent work. Cheap to call often. */
	kick() {
		if (!this.#started || this.#closed || this.#hub.closing.aborted) return;
		if (this.#ticking) {
			this.#again = true;
			return;
		}
		this.#ticking = true;
		void this.#tick()
			.catch((error) => console.error("The board:", error))
			.finally(() => {
				this.#ticking = false;
				if (this.#again) {
					this.#again = false;
					this.kick();
				}
			});
	}

	async #tick() {
		const hub = this.#hub;
		this.#recover();
		this.#endSilent();
		for (const project of projects(hub)) {
			if (hub.closing.aborted) return;
			if (!existsSync(project.path)) {
				this.#setIdle(project.id, `${project.path} isn't there any more.`);
				continue;
			}
			try {
				await this.#nextLanding(project);
				await this.#claimFor(project);
			} catch (error) {
				this.#setIdle(project.id, error instanceof Error ? error.message.slice(0, 500) : String(error));
			}
		}
	}

	#setIdle(project: string, why: string | null) {
		if ((this.#idle.get(project) ?? null) === why) return;
		if (why) this.#idle.set(project, why);
		else this.#idle.delete(project);
		this.#hub.bus.tell("projects", project);
	}

	async #claimFor(project: Project) {
		const hub = this.#hub;
		let why: string | null = null;
		const missing = new Map<string, string | null>();
		for (const task of claimable(hub, project.id)) {
			const taken = hub.db.get<{ n: number }>(
				"SELECT count(*) AS n FROM runs r JOIN tasks t ON t.id = r.task WHERE t.project = ? AND r.ended_at IS NULL",
				project.id,
			)!.n;
			// Read again: a person may have changed it while we asked a worker.
			const { agents, mend } = projectBy(hub, project.id);
			if (taken >= agents) break;
			if (mend !== null && mend !== task.number) {
				why ??= `The checks fail on ${project.target}. Task ${mend} is to fix that, and the others wait for it.`;
				continue;
			}
			const name = task.worker ?? project.worker;
			if (!missing.has(name)) {
				const worker = hub.workers[name];
				missing.set(
					name,
					// What never works comes first: at night nobody is there to read it.
					(!worker
						? "This worker isn't part of this version yet."
						: name !== "hub" && staysHere(hub, project.id)
							? `${workerNames[name]} works in the cloud, and the mode is Local only. Let the hub's own agent work here, or change the mode.`
							: await worker.missing(hub, project)) ?? notNow(hub, project, name),
				);
			}
			const no = missing.get(name);
			if (no) {
				why ??= no;
				continue;
			}
			if (hub.closing.aborted) return;
			this.#claim(project, task.id);
		}
		this.#setIdle(project.id, why);
	}

	#claim(project: Project, id: number) {
		const hub = this.#hub;
		const run = token();
		const claimed = hub.db.tx(() => {
			const task = taskRow(hub, id);
			if (task.state !== "ready" || task.stuck) return null;
			const names = new Set(
				hub.db
					.all<{ agent: string }>(
						"SELECT r.agent FROM runs r JOIN tasks t ON t.id = r.task WHERE t.project = ? AND r.ended_at IS NULL",
						project.id,
					)
					.map((row) => row.agent),
			);
			let number = 1;
			while (names.has(`Agent ${number}`)) number++;
			const now = hub.now().toISOString();
			hub.db.run(
				"INSERT INTO runs (id, task, agent, worker, model, worktree, started_at, beat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				run,
				id,
				`Agent ${number}`,
				task.worker ?? project.worker,
				task.model ?? project.model,
				treePath(hub, project.id, task.number),
				now,
				now,
			);
			place(hub, id, "working", { retry_at: null });
			return `Agent ${number}`;
		});
		if (!claimed) return;
		const live: Live = { run, task: id, stop: new AbortController(), early: [], over: Promise.resolve() };
		this.#live.set(run, live);
		live.over = this.#work(live, claimed)
			.catch((error) => console.error("A run's end:", error)) // #recover ends it once that can be saved.
			.finally(() => {
				this.#live.delete(run);
				this.#beats.delete(run);
				this.kick();
			});
	}

	/** One run, from the worktree to what it left behind. */
	async #work(live: Live, agent: string) {
		const hub = this.#hub;
		const signal = AbortSignal.any([live.stop.signal, hub.closing]);
		const emit = (step: Step) => this.#emit(live.run, step);
		let ended: Ended;
		let tree: Tree | null = null;
		let given: string | null = null;
		try {
			const project = projectBy(hub, taskRow(hub, live.task).project);
			// Checking out a large repository can be quiet for longer than an agent may.
			const alive = setInterval(() => this.#beat(live.run), 1000);
			const ready = await this.#prepare(live, project, agent, emit, signal).finally(() =>
				clearInterval(alive),
			);
			tree = ready.tree;
			if (ready.stuck) ended = { result: "stuck", why: ready.stuck };
			else if (signal.aborted) ended = { result: "stopped" };
			else {
				const row = taskRow(hub, live.task);
				const task = taskBy(hub, live.task);
				given = row.feedback;
				const name = task.worker ?? project.worker;
				const before = hub.db.all<Pick<RunRow, "session" | "worker">>(
					"SELECT session, worker FROM runs WHERE task = ? AND id <> ? ORDER BY started_at DESC, rowid DESC",
					live.task,
					live.run,
				);
				const feedback = [given, ready.conflict].filter(Boolean).join("\n\n");
				live.working = hub.workers[name]!.start(hub, {
					id: live.run,
					agent,
					project,
					task,
					worktree: ready.tree.path,
					branch: row.branch!,
					base: row.base_sha!,
					model: task.model ?? project.model,
					attempt: before.length,
					returned: row.returned,
					session: before.find((one) => one.worker === name && one.session)?.session ?? null,
					feedback: feedback || null,
					signal,
					say: (to, text) => this.say(project.id, agent, to, text, live.task),
					emit,
					beat: () => this.#beat(live.run),
				});
				for (const { from, text } of live.early.splice(0)) this.#deliver(live, from, text);
				// A worker that doesn't listen to its signal must not hold up the board for ever.
				const cutOff = new Promise<Ended>((resolve) => {
					const after = () =>
						void wait(15_000, undefined, { ref: false }).then(() => resolve({ result: "stopped" }));
					if (signal.aborted) after();
					else signal.addEventListener("abort", after, { once: true });
				});
				ended = await Promise.race([live.working.done, cutOff]);
			}
		} catch (error) {
			ended = signal.aborted
				? { result: "stopped" }
				: { result: "failed", why: error instanceof Error ? error.message : String(error) };
		}
		if (this.#closed) return;
		try {
			await this.#wrapUp(live, agent, ended, tree, given);
		} catch (error) {
			if (this.#closed) return;
			const why = error instanceof Error ? error.message : String(error);
			hub.db.tx(() => {
				this.#endRun(live.run, "failed", why);
				if (hub.db.get("SELECT 1 FROM tasks WHERE id = ?", live.task)) {
					place(hub, live.task, "ready", { stuck: why.slice(0, 1000) });
				}
			});
		}
	}

	async #prepare(
		live: Live,
		project: Project,
		agent: string,
		emit: (step: Step) => void,
		signal: AbortSignal,
	) {
		const hub = this.#hub;
		const row = taskRow(hub, live.task);
		const now = await line(project);
		const branch = row.branch ?? branchName(row);
		const path = treePath(hub, project.id, row.number);
		const fresh = !(await branchSha(project.path, branch)) && !existsSync(path);
		// The name goes down first: if the hub is killed after making the branch, the next one knows it is ours.
		set(hub, live.task, { branch, base_sha: fresh ? now.tip : (row.base_sha ?? now.tip) });
		const tree = await openTree(project, path, { branch, from: now.tip });
		await ownBranch(tree, branch, now.tip);
		let conflict: string | null = null;
		if (!fresh) {
			// What an earlier run left, and what landed since. The agent starts from both.
			if (await commitAll(tree, `Work so far on #${row.number}`, agent)) {
				for (const commit of new Set([now.tip, now.target])) {
					if (await contains(tree.path, branch, commit)) continue;
					emit({ type: "note", text: `Merged the newest ${project.target}` });
					const files = await mergeIn(tree, commit, `Merge ${project.target}`, agent);
					if (files.length) break;
				}
			}
			const left = merging(tree) ? await conflicts(tree) : [];
			if (left.length) {
				conflict = `${project.target} was merged into your branch, and these files have conflicts. Edit each one so that both sides' intent is kept and no <<<<<<< or >>>>>>> lines are left. The merge is committed for you at the end:\n${left.join("\n")}`;
			}
			set(hub, live.task, { base_sha: await git(["merge-base", now.tip, branch], { in: project.path }) });
		}
		if (project.setup.trim() && setUpWith(tree) !== project.setup && !signal.aborted) {
			emit({ type: "tool", id: "setup", kind: "command", title: project.setup });
			const ran = await runCommand(hub, {
				command: project.setup,
				root: tree.path,
				cache: join(hub.home, "cache", project.id),
				network: true,
				timeoutMs: project.checkMinutes * 60_000,
				signal,
				onOutput: (text) => {
					this.#beat(live.run);
					emit({ type: "delta", of: "setup", text });
				},
				unsandboxed: true, // A person wrote it.
			});
			const ok = ran.ended === "exit" && ran.code === 0;
			emit({ type: "tool_done", id: "setup", ok, output: ran.output, code: ran.code ?? undefined });
			if (ran.ended === "stopped") return { tree, conflict, stuck: null };
			if (!ok) {
				const last = ran.output.trim().split("\n").slice(-5).join("\n");
				return { tree, conflict, stuck: `The project's setup command failed: ${project.setup}\n${last}` };
			}
			markSetUp(tree, project.setup);
		}
		return { tree, conflict, stuck: null };
	}

	async #wrapUp(live: Live, agent: string, ended: Ended, tree: Tree | null, given: string | null) {
		const hub = this.#hub;
		const row = hub.db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", live.task);
		if (!row) return;
		const summary = ended.result === "done" ? `\n\n${ended.summary}`.trimEnd() : "";
		if (tree && existsSync(tree.path)) await ownBranch(tree, row.branch!, row.base_sha!);
		const committed =
			!tree ||
			!existsSync(tree.path) ||
			(await commitAll(
				tree,
				ended.result === "done"
					? `${row.title}${summary}\n\nTask #${row.number}`
					: `Work so far on #${row.number}`,
				agent,
			));
		if (ended.result === "done" && committed && !(await this.#changed(row))) {
			// Landing nothing would look like success.
			ended = { result: "stuck", why: `It changed nothing. It says: ${ended.summary || "nothing"}` };
		}
		hub.db.tx(() => {
			// Feedback was read by this run. What came in meanwhile, or wasn't read to the end, stays for the next.
			const read = ended.result !== "stopped" && given !== null && taskRow(hub, live.task).feedback === given;
			const rest = read ? { feedback: null } : {};
			if (ended.result === "done") {
				this.#endRun(live.run, "done", ended.summary);
				if (!committed) {
					const feedback = "You said you were done, but conflict markers were still in the files.";
					if (read) set(hub, live.task, rest);
					this.#comesBack(live.task, feedback);
				} else {
					place(hub, live.task, "review", { ...rest, failures: 0, stuck: null });
					this.#enqueue(row.project, live.task, live.run, !projectBy(hub, row.project).review);
				}
			} else if (ended.result === "stuck") {
				this.#endRun(live.run, "stuck", ended.why);
				place(hub, live.task, "ready", { ...rest, stuck: ended.why.slice(0, 4000) });
			} else if (ended.result === "failed") {
				this.#endRun(live.run, "failed", ended.why);
				const failures = row.failures + 1;
				const now = hub.now().getTime();
				// A reset that is already over would have it claimed again and again without a pause.
				const at = ended.retryAt
					? Math.max(Date.parse(ended.retryAt) || 0, now + 60_000)
					: now + failures * 60_000;
				// Waiting for a quota isn't the task's fault, so it doesn't count.
				place(hub, live.task, "ready", {
					failures: ended.retryAt ? row.failures : failures,
					retry_at: new Date(at).toISOString(),
					stuck:
						!ended.retryAt && failures >= maxFailures
							? `It broke ${failures} times. ${ended.why}`.slice(0, 4000)
							: null,
				});
			} else {
				const { why } = live;
				const note =
					why === "silent"
						? "Nothing was heard from it for 5 minutes."
						: why === "long"
							? "It worked for 6 hours without finishing."
							: why === "local"
								? "The mode was switched to Local only, and this agent works in the cloud."
								: why
									? "A person stopped it."
									: "The hub stopped.";
				this.#endRun(live.run, why === "silent" || why === "long" ? "lost" : "stopped", note);
				const failures = row.failures + Number(why === "silent");
				const stuck =
					why === "person"
						? stoppedByPerson
						: why === "long"
							? `${note} Its work is kept.`
							: why === "silent" && failures >= maxFailures
								? `It broke ${failures} times. ${note}`
								: null;
				place(hub, live.task, why === "shelved" ? "idea" : "ready", { failures, stuck });
			}
		});
	}

	/** Whether the task's branch has anything that isn't on the target. */
	async #changed({ project: id, branch }: TaskRow): Promise<boolean> {
		const project = projectBy(this.#hub, id);
		const at = { in: project.path };
		const { tip, target } = await line(project);
		// Work that waits beside the target and the person's own commits on it can both have been merged in.
		// Neither is this task's doing, so it is compared with the two together.
		const bases = new Set<string>();
		for (const commit of [tip, target])
			for (const base of (await git(["merge-base", "--all", commit, `refs/heads/${branch}`], at)).split("\n"))
				bases.add(base);
		const [from, other, more] = (await git(["merge-base", "--independent", ...bases], at)).split("\n");
		if (other) {
			const joined = await gitCode(["merge-tree", "--write-tree", from!, other], { ...at, ok: [1, 129] });
			// They don't go together by themselves, so somebody had to do something about it.
			if (more || joined.code !== 0) return true;
			return this.#differ(at, joined.out, `refs/heads/${branch}`);
		}
		return this.#differ(at, from!, `refs/heads/${branch}`);
	}
	async #differ(at: { in: string }, from: string, to: string): Promise<boolean> {
		const quiet = ["diff", "--quiet", "--no-ext-diff", "--no-textconv", from, to, "--"];
		return (await gitCode(quiet, { ...at, ok: [1] })).code === 1;
	}

	/**
	 * Its work didn't make it. The next run is told why, and starts from what is there. That others landed on the same
	 * lines first is no mistake of its own, so a conflict doesn't count.
	 */
	#comesBack(id: number, feedback: string, counts = true) {
		const hub = this.#hub;
		const row = taskRow(hub, id);
		const returned = row.returned + Number(counts);
		const stuck =
			counts && returned >= maxReturned
				? `Its work came back ${returned} times. Last: ${feedback}`.slice(0, 4000)
				: null;
		// What people wrote since the last run ended still has to reach the next one.
		const all = [feedback, row.feedback].filter(Boolean).join("\n\n");
		place(hub, id, "ready", { feedback: all, returned, stuck });
	}

	#endRun(id: string, result: string, note: string) {
		const { db, now } = this.#hub;
		const row = db.get<{ task: number }>("SELECT task FROM runs WHERE id = ?", id);
		const at = now().toISOString();
		if (
			db.run(
				"UPDATE runs SET ended_at = ?, result = ?, note = ? WHERE id = ? AND ended_at IS NULL",
				at,
				result,
				note.slice(0, 20_000),
				id,
			).changes
		) {
			this.#hub.bus.tell("runs", id, { id: 0, run: id, task: row?.task, at, ended: result });
		}
	}

	/** Never throws: it is called from the middle of an agent's output, where nobody would catch it. */
	#emit(run: string, step: Step) {
		if (this.#closed) return;
		try {
			this.#write(run, step);
		} catch (error) {
			console.error("A step could not be saved:", error instanceof Error ? error.message : error);
		}
	}
	#write(run: string, step: Step) {
		const { db, bus, now } = this.#hub;
		const at = now().toISOString();
		if (!db.get("SELECT 1 FROM runs WHERE id = ? AND ended_at IS NULL", run)) return;
		this.#beat(run);
		let id = 0;
		if (step.type !== "delta") {
			id = db.run(
				"INSERT INTO run_events (run, at, body) VALUES (?, ?, ?)",
				run,
				at,
				JSON.stringify(step),
			).id;
			if (step.type === "usage") {
				db.run(
					"UPDATE runs SET tokens = tokens + ?, cost = cost + ?, unpriced = max(unpriced, ?) WHERE id = ?",
					step.tokens,
					step.cost,
					+!!step.unpriced,
					run,
				);
			}
			if (step.type === "session") db.run("UPDATE runs SET session = ? WHERE id = ?", step.id, run);
			if (step.type === "model") db.run("UPDATE runs SET model = ? WHERE id = ?", step.model, run);
		}
		bus.tell("runs", run, { id, run, task: this.#live.get(run)?.task, at, step });
	}

	#beats = new Map<string, number>();
	#beat(run: string) {
		const now = this.#hub.now().getTime();
		if (this.#closed || now - (this.#beats.get(run) ?? 0) < 5000) return;
		this.#beats.set(run, now);
		try {
			this.#hub.db.run(
				"UPDATE runs SET beat_at = ? WHERE id = ? AND ended_at IS NULL",
				new Date(now).toISOString(),
				run,
			);
		} catch (error) {
			console.error("A sign of life could not be saved:", error instanceof Error ? error.message : error);
		}
	}

	#endSilent() {
		const { db, now } = this.#hub;
		const before = new Date(now().getTime() - silence).toISOString();
		// One that waits for a person's yes is quiet for a good reason.
		for (const { id } of db.all<{ id: string }>(
			`SELECT id FROM runs WHERE ended_at IS NULL AND beat_at < ?
				AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run = runs.id AND a.state = 'waiting')`,
			before,
		)) {
			void this.#stop(id, "silent");
		}
		// How long a person took to say yes isn't known here, so runs that asked for one are left alone.
		for (const { id } of db.all<{ id: string }>(
			`SELECT id FROM runs WHERE ended_at IS NULL AND started_at < ?
				AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run = runs.id)`,
			new Date(now().getTime() - longest).toISOString(),
		)) {
			void this.#stop(id, "long");
		}
	}

	#stop(run: string, why: Why): Promise<void> {
		const live = this.#live.get(run);
		if (!live) return Promise.resolve();
		live.why ??= why;
		live.stop.abort();
		void live.working?.stop().catch(() => {});
		return live.over;
	}

	// Landing

	#enqueue(project: string, task: number | null, run: string | null, toTarget: boolean) {
		const hub = this.#hub;
		const { id } = hub.db.run(
			"INSERT INTO landings (project, task, run, land, state, created_at) VALUES (?, ?, ?, ?, 'waiting', ?)",
			project,
			task,
			run,
			Number(toTarget),
			hub.now().toISOString(),
		);
		hub.bus.tell("landings", id, { task });
		if (task !== null) told(hub, task);
	}

	async #nextLanding(project: Project) {
		const hub = this.#hub;
		if (this.#landing.has(project.id)) return;
		const next = () =>
			hub.db.get<{ id: number }>(
				// What came back goes first, or with many agents on the same lines it could lose every time.
				`SELECT id FROM landings l WHERE project = ? AND state = 'waiting' ORDER BY land DESC,
					(SELECT count(*) FROM landings b WHERE b.task = l.task AND b.state = 'failed') DESC, id LIMIT 1`,
				project.id,
			);
		let row = next();
		if (!row && (await settle(hub, project))) {
			// The person committed while finished work waited beside. Join them, unless that failed on these commits already.
			const { target, tip } = await line(project);
			const tried = hub.db.get(
				"SELECT 1 FROM landings WHERE project = ? AND task IS NULL AND state = 'failed' AND onto = ? AND head = ?",
				project.id,
				tip,
				target,
			);
			if (!tried) this.#enqueue(project.id, null, null, true);
			row = next();
		}
		if (!row || hub.closing.aborted) return;
		const stop = new AbortController();
		const { id } = row;
		const over = this.#runLanding(id, stop.signal)
			.catch((error) => {
				if (!this.#closed) console.error("Landing:", error);
			})
			.finally(() => {
				this.#landing.delete(project.id);
				this.kick();
			});
		this.#landing.set(project.id, { id, stop, over });
	}

	async #runLanding(id: number, stop: AbortSignal) {
		const hub = this.#hub;
		const result = await land(hub, id, AbortSignal.any([stop, hub.closing]));
		if (this.#closed) return;
		const row = hub.db.get<{ project: string; task: number | null; run: string | null; land: number }>(
			"SELECT project, task, run, land FROM landings WHERE id = ?",
			id,
		);
		if (!row) return; // Deleted meanwhile.
		if (result.state === "stopped") {
			if (hub.closing.aborted)
				hub.db.run("UPDATE landings SET state = 'waiting', ended_at = NULL WHERE id = ?", id);
			return;
		}
		if (row.task === null) {
			hub.bus.tell("projects", row.project);
			if (result.state === "failed" && row.land) {
				const { target } = projectBy(hub, row.project);
				hub.db.run(
					"UPDATE projects SET note = ? WHERE id = ?",
					`Your commits on ${target} and the finished work on roundhouse/${target} don't go together by themselves. Merge roundhouse/${target} into ${target} to settle it. ${result.feedback}`.slice(
						0,
						2000,
					),
					row.project,
				);
				hub.bus.tell("projects", row.project);
			}
			return;
		}
		if (result.state === "landed") {
			const { branch, number } = taskRow(hub, row.task);
			const project = projectBy(hub, row.project);
			place(hub, row.task, "landed", {
				landed_sha: result.sha,
				stuck: null,
				feedback: null,
				returned: 0,
				failures: 0,
			});
			if (row.run) outcome(hub, row.run, "landed");
			await this.#tidy(project, treePath(hub, project.id, number), branch);
		} else if (result.state === "passed") {
			told(hub, row.task);
			hub.bus.tell("projects", row.project);
		} else if (result.reason === "git") {
			// Not something an agent can put right.
			place(hub, row.task, "ready", { stuck: result.feedback.slice(0, 4000) });
		} else {
			// A conflict or a failed setup says nothing about the model.
			if (row.run && result.reason === "checks") outcome(hub, row.run, "failed");
			this.#comesBack(row.task, result.feedback, result.reason !== "conflict");
		}
	}

	/** Stops the landing of a task, or takes it out of the queue. */
	async #stopLanding(task: number) {
		const hub = this.#hub;
		hub.db.run(
			"UPDATE landings SET state = 'stopped', ended_at = ? WHERE task = ? AND state = 'waiting'",
			hub.now().toISOString(),
			task,
		);
		const row = hub.db.get<{ id: number; project: string }>(
			"SELECT id, project FROM landings WHERE task = ? AND state = 'checking'",
			task,
		);
		const now = row && this.#landing.get(row.project);
		if (now && now.id === row.id) {
			now.stop.abort();
			await now.over;
		}
	}

	// What a person does

	async move(id: number, move: Move) {
		const task = taskBy(this.#hub, id);
		const live = task.run && this.#live.get(task.run.id);
		if (task.state === "working" && live && move.state !== "working") {
			if (move.state !== "idea" && move.state !== "ready") return reorder(this.#hub, id, move); // Says why not.
			await this.#stop(live.run, move.state === "idea" ? "shelved" : "person");
			if (taskRow(this.#hub, id).state === move.state && move.before !== undefined)
				reorder(this.#hub, id, move);
		} else if (task.state === "review" && move.state === "landed") return this.approve(id);
		else if (task.state === "review" && (move.state === "ready" || move.state === "idea")) {
			await this.sendBack(id, "", move.state);
			if (move.before !== undefined) reorder(this.#hub, id, move);
		} else {
			reorder(this.#hub, id, move);
			if (move.state === "ready" && task.state !== "ready") this.resume(id);
		}
		this.kick();
	}

	/** "Land it", after a look. */
	approve(id: number) {
		const hub = this.#hub;
		const task = taskBy(hub, id);
		if (task.state !== "review") throw new Refused("There is nothing to land.");
		if (task.landing?.state !== "passed") {
			throw new Refused(task.landing?.land ? "It is landing already." : "Its checks haven't passed yet.");
		}
		this.#enqueue(task.project, id, task.landing.run, true);
		this.kick();
	}

	async sendBack(id: number, note: string, to: "ready" | "idea" = "ready") {
		const hub = this.#hub;
		if (taskRow(hub, id).state !== "review") throw new Refused("It isn't in review.");
		await this.#stopLanding(id);
		const row = taskRow(hub, id);
		if (row.state !== "review") throw new Refused("It landed just before.");
		const { landing } = taskBy(hub, id);
		if (note.trim() && landing?.state === "passed" && landing.run) outcome(hub, landing.run, "failed");
		const said = note.trim() && `A person looked at your work and sent it back:\n${note.trim()}`;
		const feedback = [said, row.feedback].filter(Boolean).join("\n\n") || null;
		place(hub, id, to, { feedback, returned: 0, failures: 0, stuck: null, retry_at: null });
		this.kick();
	}

	async stop(id: number) {
		const { run } = taskBy(this.#hub, id);
		if (!run || !this.#live.has(run.id)) throw new Refused("No agent is on it.");
		await this.#stop(run.id, "person");
	}

	/** A person dealt with whatever held it up. */
	resume(id: number, note = "") {
		const hub = this.#hub;
		const row = taskRow(hub, id);
		if (row.state === "landed" || row.state === "working") return;
		const feedback = [row.feedback, note.trim() && `A person says:\n${note.trim()}`]
			.filter(Boolean)
			.join("\n\n");
		set(hub, id, { stuck: null, retry_at: null, returned: 0, failures: 0, feedback: feedback || null });
		told(hub, id);
		this.kick();
	}

	/** To whoever is on the task now, else to the next one. */
	message(id: number, from: string, text: string) {
		const hub = this.#hub;
		const row = taskRow(hub, id);
		if (row.state === "landed") throw new Refused("It has landed. Nobody works on it any more.");
		const run = taskBy(hub, id).run;
		const live = run && this.#live.get(run.id);
		hub.db.run(
			"INSERT INTO agent_messages (project, sender, receiver, task, text, at) VALUES (?, ?, ?, ?, ?, ?)",
			row.project,
			from,
			run?.agent ?? null,
			id,
			text,
			hub.now().toISOString(),
		);
		if (live?.working) this.#deliver(live, from, text);
		else if (live) live.early.push({ from, text });
		else
			set(hub, id, {
				feedback: [row.feedback, `${from === "person" ? "A person" : from} says:\n${text}`]
					.filter(Boolean)
					.join("\n\n"),
			});
		told(hub, id);
	}
	#deliver(live: Live, from: string, text: string) {
		this.#emit(live.run, { type: "message", from, text });
		live.working!.message(from, text);
	}

	/** From one agent to its peers: "Agent 2", or null for everyone on the project. Gives who heard it. */
	say(
		project: string,
		sender: string,
		receiver: string | null,
		text: string,
		task: number | null = null,
	): string[] {
		const hub = this.#hub;
		hub.db.run(
			"INSERT INTO agent_messages (project, sender, receiver, task, text, at) VALUES (?, ?, ?, ?, ?, ?)",
			project,
			sender,
			receiver,
			task,
			text,
			hub.now().toISOString(),
		);
		const heard: string[] = [];
		for (const { id, agent } of hub.db.all<{ id: string; agent: string }>(
			"SELECT r.id, r.agent FROM runs r JOIN tasks t ON t.id = r.task WHERE t.project = ? AND r.ended_at IS NULL",
			project,
		)) {
			const live = this.#live.get(id);
			if (!live || agent === sender || (receiver !== null && agent !== receiver)) continue;
			if (live.working) this.#deliver(live, sender, text);
			else live.early.push({ from: sender, text });
			heard.push(agent);
		}
		return heard;
	}

	/** Runs a project's commands on its target as it is, to find out now what would send every task back. */
	async tryCommands(id: string) {
		const hub = this.#hub;
		const project = projectBy(hub, id);
		hub.db.run(
			"UPDATE landings SET state = 'stopped' WHERE project = ? AND task IS NULL AND land = 0 AND state = 'waiting'",
			id,
		);
		const now = this.#landing.get(id);
		if (now && hub.db.get("SELECT 1 FROM landings WHERE id = ? AND task IS NULL AND land = 0", now.id)) {
			now.stop.abort();
			await now.over;
		}
		if (project.setup.trim() || project.checks.trim()) {
			const { id: made } = hub.db.run(
				"INSERT INTO landings (project, land, state, checks, created_at) VALUES (?, 0, 'waiting', ?, ?)",
				id,
				commandsOf(project),
				hub.now().toISOString(),
			);
			hub.bus.tell("landings", made, { task: null, project: id });
		}
		hub.bus.tell("projects", id);
		this.kick();
	}

	/** Everyone puts down their work now. It stays on the branches, and the tasks go back to Ready. */
	async stopAll(project: string) {
		const hub = this.#hub;
		projectBy(hub, project);
		hub.db.run("UPDATE projects SET agents = 0 WHERE id = ?", project);
		hub.bus.tell("projects", project);
		const mine = [...this.#live.values()].filter((live) => taskRow(hub, live.task).project === project);
		await Promise.all(
			mine.map(async (live) => {
				await this.#stop(live.run, "person");
				// The project is paused, which is reason enough: each task doesn't need its own.
				set(hub, live.task, { stuck: null });
				told(hub, live.task);
			}),
		);
	}

	/** The task, its worktree, and its branch unless there is work on it that landed nowhere. */
	async remove(id: number): Promise<{ kept: string | null }> {
		const hub = this.#hub;
		const row = taskRow(hub, id);
		const run = taskBy(hub, id).run;
		if (run) await this.#stop(run.id, "deleted");
		await this.#stopLanding(id);
		const project = projectBy(hub, row.project);
		let kept: string | null = null;
		if (existsSync(project.path)) {
			await closeTree(project, treePath(hub, project.id, row.number));
			const { branch } = taskRow(hub, id);
			const head = branch && (await branchSha(project.path, branch));
			if (head) {
				if (await contains(project.path, (await line(project)).tip, head)) {
					await git(["branch", "--quiet", "-D", "--", branch], { in: project.path });
				} else kept = branch;
			}
		}
		hub.db.run("DELETE FROM tasks WHERE id = ?", id);
		hub.bus.tell("tasks", id, { project: project.id });
		this.kick();
		return { kept };
	}

	/** Takes a project off the board. The repository stays as it is, with the branches of unfinished tasks. */
	async removeProject(id: string) {
		const hub = this.#hub;
		const project = projectBy(hub, id);
		await this.stopAll(id);
		const landing = this.#landing.get(id);
		if (landing) {
			hub.db.run("UPDATE landings SET state = 'stopped' WHERE project = ? AND state = 'waiting'", id);
			landing.stop.abort();
			await landing.over;
		}
		if (existsSync(project.path)) {
			const common = await commonDir(project.path);
			for (const { number } of hub.db.all<{ number: number }>(
				"SELECT number FROM tasks WHERE project = ?",
				id,
			)) {
				const path = treePath(hub, id, number);
				if (treeAt(common, path)) await closeTree(project, path);
			}
			await closeTree(project, treePath(hub, id, "landing"));
		}
		await removeFolder(join(hub.home, "worktrees", id));
		await removeFolder(join(hub.home, "cache", id));
		hub.db.run("DELETE FROM projects WHERE id = ?", id);
		this.#idle.delete(id);
		hub.bus.tell("projects", id);
	}
}
