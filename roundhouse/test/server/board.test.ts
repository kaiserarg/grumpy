import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, onTestFinished, test, vi } from "vitest";
import { boardOf } from "../../src/server/board/board.ts";
import { suggest } from "../../src/server/board/look.ts";
import { proposed } from "../../src/server/board/split.ts";
import { openHub } from "../../src/server/hub.ts";
import type {
	Diff,
	Look,
	Project,
	ProjectPatch,
	Proposed,
	StepRow,
	Task,
	TaskDetail,
} from "../../src/shared/board.ts";
import { fakeWorker, put, repo, sh, until } from "./board.ts";
import { addModel, testApp } from "./helpers.ts";

// Every test makes a repository and runs git some fifty times, on machines that do other things too.
vi.setConfig({ testTimeout: 60_000 });

type Act = Parameters<typeof fakeWorker>[0];

/** A board with one project on a real repository, whose agents do what `act` says. */
async function setup(act: Act, edit: ProjectPatch = {}, files?: Record<string, string>) {
	const { worker, runs } = fakeWorker(act);
	// Before the hub, because what is made last is cleaned up first, and the hub still uses it until it has closed.
	const path = repo(files);
	const app = await testApp({ workers: { hub: worker } });
	const ask = async <T>(url: string, json?: unknown, method?: string): Promise<T> => {
		const answer = await app.call(`/api/board${url}`, { json, method });
		const value = (await answer.json()) as T & { error?: string };
		if (!answer.ok) throw new Error(`${answer.status} ${value.error}`);
		return value;
	};
	const project = await ask<Project>("/projects", { path, agents: 1, review: false, ...edit });
	const url = `/projects/${project.id}`;
	const add = (title: string, more: object = {}) => ask<Task>(`${url}/tasks`, { title, ...more });
	const task = async (number: number) => (await ask<TaskDetail>(`${url}/tasks/${number}`)).task;
	const reaches = (number: number, state: string) =>
		until(`#${number} is ${state}`, async () => {
			const now = await task(number);
			if (state !== "stuck" && now.stuck) throw new Error(`#${number} is stuck: ${now.stuck}`);
			return (state === "stuck" ? now.stuck : now.state === state) ? now : null;
		});
	const board = boardOf(app.hub);
	board.start();
	return { ...app, runs, path, project, url, ask, add, task, reaches, board };
}
const write = (run: { worktree: string }, files: Record<string, string>) => put(run.worktree, files);

test("tasks land in order, each on top of the one it needs", async () => {
	const { add, reaches, path, runs, hub, project } = await setup(
		(run) => {
			if (run.task.number === 2) expect(readFileSync(join(run.worktree, "one.txt"), "utf8")).toBe("1");
			write(run, run.task.number === 1 ? { "one.txt": "1" } : { "two.txt": "2" });
			return undefined;
		},
		{ agents: 3, checks: "test -f one.txt" },
	);
	const first = await add("Write one");
	await add("Write two", { needs: [first.id] });
	const landed = await reaches(2, "landed");
	expect(runs.map((run) => run.task.number)).toEqual([1, 2]);
	expect(sh(path, "git log --first-parent --format=%s")).toBe("Write two\nWrite one\nStart");
	// It is in the person's folder too, and nothing of ours is left behind.
	expect(sh(path, "git status --porcelain && ls")).toBe("README.md\none.txt\ntwo.txt");
	expect(landed.landedSha).toBe(sh(path, "git rev-parse main"));
	await until("the branch is gone", () => sh(path, "git branch --format='%(refname:short)'") === "main");
	expect(existsSync(join(hub.home, "worktrees", project.id, "2"))).toBe(false);
});

test("agents take tasks in the order of the column, never more than there are places", async () => {
	let working = 0;
	let most = 0;
	const { add, ask, url, reaches, runs, hub } = await setup(
		async (run) => {
			most = Math.max(most, ++working);
			// The first two see each other, so there really were two at once.
			if (run.task.title === "Two" || run.task.title === "Four") await until("both work", () => most === 2);
			write(run, { [`${run.task.number}.txt`]: "x" });
			working--;
			return undefined;
		},
		{ agents: 0 },
	);
	await add("One");
	const second = await add("Two");
	await add("Three", { priority: 3 });
	const urgent = await add("Four", { priority: 1 });
	// Urgent goes on top by itself; a person's order counts after that.
	await ask(`/tasks/${second.id}/move`, { state: "ready", before: urgent.id });
	await ask(url, { agents: 2 }, "PATCH");
	await Promise.all([1, 2, 3, 4].map((number) => reaches(number, "landed")));
	const claims = hub.db.all("SELECT t.title FROM runs r JOIN tasks t ON t.id = r.task ORDER BY r.rowid");
	expect(claims.map((claim) => claim.title)).toEqual(["Two", "Four", "One", "Three"]);
	expect(most).toBe(2);
	expect(new Set(runs.map((run) => run.agent))).toEqual(new Set(["Agent 1", "Agent 2"]));
});

test("a person's changes are left alone, and finished work waits beside them", async () => {
	const { add, reaches, path, ask, url, board } = await setup(
		(run) => write(run, { "new.txt": run.task.title }) as undefined,
	);
	writeFileSync(join(path, "README.md"), "half a thought");
	const before = sh(path, "git rev-parse HEAD");
	await add("First");
	const task = await reaches(1, "landed");
	expect(sh(path, "git rev-parse HEAD")).toBe(before);
	expect(sh(path, "git status --porcelain")).toBe("M README.md");
	expect(task.landing?.note).toContain("aren't committed");
	expect((await ask<{ project: Project }>(url)).project.note).toContain("roundhouse/main");
	expect(sh(path, "git show roundhouse/main:new.txt")).toBe("First");

	// The next one builds on it all the same.
	await add("Second");
	await reaches(2, "landed");
	expect(sh(path, "git log --first-parent --format=%s roundhouse/main")).toBe("Second\nFirst\nStart");

	// Stashed: main moves by itself.
	sh(path, "git stash -q");
	board.kick();
	await until("main moved", () => existsSync(join(path, "new.txt")));
	await until("the note is gone", async () => (await ask<{ project: Project }>(url)).project.note === null);
	expect(sh(path, "git branch --list 'roundhouse/*'")).toBe("");
	expect(sh(path, "git stash pop -q && cat README.md")).toBe("half a thought");
});

test("a person's commit and the work that waited don't count as what an agent did", async () => {
	const { add, reaches, path } = await setup((run) => {
		if (run.task.number === 1) write(run, { "agent.txt": "a" });
		else {
			writeFileSync(join(path, "README.md"), "person");
			sh(path, "git commit -qam Mine");
			// The board does this itself when a run starts again.
			sh(run.worktree, "git -c user.name=x -c user.email=x@x merge -q -m Both main roundhouse/main");
		}
		return undefined;
	});
	writeFileSync(join(path, "README.md"), "half a thought");
	await add("First");
	await reaches(1, "landed");
	await add("Lazy");
	expect((await reaches(2, "stuck")).stuck).toContain("changed nothing");
});

test("a landing that a person's commit cut short is finished, and leaves nothing half done", async () => {
	const { add, reaches, path } = await setup((run) => {
		write(run, { "README.md": "agent\n", "new.txt": "x" });
		// What git leaves: the files are written, and the branch couldn't move.
		put(path, { "README.md": "agent\n", "new.txt": "x" });
		sh(path, "git add -A");
		return undefined;
	});
	await add("Cut short");
	expect((await reaches(1, "landed")).landing?.note).toBeNull();
	expect(sh(path, "git status --porcelain && git show main:new.txt")).toBe("x");
	expect(sh(path, "git branch --list 'roundhouse/*'")).toBe("");
});

test("a person's commit meanwhile is joined with the work that waited", async () => {
	const { add, reaches, path, board } = await setup((run) => write(run, { "agent.txt": "a" }) as undefined, {
		checks: "test -f agent.txt",
	});
	writeFileSync(join(path, "README.md"), "changed");
	await add("Agent's");
	await reaches(1, "landed");
	sh(path, "git commit -qam Mine");
	board.kick();
	await until("both are in", () => existsSync(join(path, "agent.txt")));
	expect(readFileSync(join(path, "README.md"), "utf8")).toBe("changed");
	expect(sh(path, "git status --porcelain")).toBe("");
});

test("another branch checked out: the target moves, the folder doesn't", async () => {
	const { add, reaches, path } = await setup((run) => write(run, { "new.txt": "x" }) as undefined);
	sh(path, "git switch -qc mine && echo mine > mine.txt && git add -A");
	await add("Work");
	await reaches(1, "landed");
	expect(sh(path, "git branch --show-current && git status --porcelain")).toBe("mine\nA  mine.txt");
	expect(sh(path, "git show main:new.txt")).toBe("x");
});

test("failed checks go back to the agent with the output, then to a person", async () => {
	const { add, reaches, runs, path } = await setup(
		(run) => {
			write(run, { "a.txt": `try ${run.attempt}` });
			return undefined;
		},
		{ checks: "echo looked at $(cat a.txt); exit 3" },
	);
	await add("Never right");
	const stuck = await reaches(1, "stuck");
	expect(stuck.state).toBe("ready");
	expect(stuck.stuck).toContain("came back 4 times");
	expect(runs).toHaveLength(4);
	expect(runs[0]!.feedback).toBeNull();
	expect(runs[2]!.feedback).toContain("looked at try 1");
	expect(runs[2]!.feedback).toContain("exit code 3");
	expect(runs[3]!.returned).toBe(3);
	expect(sh(path, "git log --format=%s main")).toBe("Start");
});

test("a project's commands are tried on main when they are set, and an agent hears that main was red", async () => {
	const { ask, url, add, reaches, runs, path } = await setup(
		(run) => {
			if (run.attempt) return { result: "stuck", why: "Not mine." };
			write(run, { [run.task.number === 1 ? "x" : "tool"]: "x" });
			return undefined;
		},
		{ checks: "test -f tool || { echo no such tool >&2; exit 127; }" },
	);
	const trial = (state: string) =>
		until(`the trial ${state}`, async () => {
			const { project } = await ask<{ project: Project }>(url);
			return project.trial?.state === state ? project.trial : null;
		});
	const failed = await trial("failed");
	expect((await ask<{ output: string }>(`/landings/${failed.id}`)).output).toContain("no such tool");
	await add("Try");
	await reaches(1, "stuck");
	expect(runs[1]!.feedback).toContain("before your change too");
	await add("Put the tool in");
	await reaches(2, "landed");
	await trial("landed"); // It was checked as main became, so that is what is known about main now.

	await ask(url, { checks: "sleep 60" }, "PATCH");
	await trial("checking");
	await ask(url, { checks: "test -f README.md" }, "PATCH"); // The one before isn't waited for.
	await trial("passed");
	await ask(url, { name: "Other" }, "PATCH");
	expect((await ask<{ project: Project }>(url)).project.trial?.state).toBe("passed");
	expect(sh(path, "git log --format=%s --first-parent main && git status --porcelain")).toBe(
		"Put the tool in\nStart",
	);
});

test("while main is red, one task mends it and the others wait; landing it makes main green", async () => {
	const { add, ask, url, reaches, runs, project } = await setup(
		(run) => {
			write(run, { [run.task.title.startsWith("Make") ? "ok" : "other"]: "x" });
			return undefined;
		},
		{ agents: 0, checks: "test -f ok" },
	);
	const now = async () => (await ask<{ project: Project }>(url)).project;
	await until("main is red", async () => (await now()).trial?.state === "failed");
	await add("Something else", { priority: 1 });
	const mend = await ask<Task>(`${url}/mend`, {});
	expect(mend).toMatchObject({ title: "Make the checks pass on main", priority: 1, state: "ready" });
	expect((await ask<Task>(`${url}/mend`, {})).id).toBe(mend.id); // pressed twice
	expect((await now()).mend).toBe(mend.number);
	await ask(url, { agents: 3 }, "PATCH");
	await reaches(1, "landed");
	expect(runs.map((run) => run.task.number)).toEqual([2, 1]);
	const after = await now();
	expect(after).toMatchObject({ mend: null, idle: null, trial: { state: "landed" } });
	await expect(ask(`/projects/${project.id}/mend`, {})).rejects.toThrow("The checks don't fail");
});

test("checks that never end are ended, and their time limit is said", async () => {
	const { hub, add, ask, url, reaches, runs } = await setup((run) => {
		write(run, { a: String(run.attempt) });
		return run.attempt ? { result: "stuck", why: "Enough." } : undefined;
	});
	// Below what a person can set, so that the test is quick.
	hub.db.run("UPDATE projects SET checks = 'sleep 60', check_minutes = 0 WHERE id = 'x'");
	await ask(url, { checks: "sleep 60 & sleep 60" }, "PATCH");
	hub.db.raw.exec("UPDATE projects SET check_minutes = 0");
	await add("Slow");
	await reaches(1, "stuck");
	expect(runs[1]!.feedback).toContain("did not finish");
});

test("a conflict comes back with both sides in the files, and lands once it is settled", async () => {
	const { add, reaches, runs, path } = await setup(
		async (run) => {
			const file = join(run.worktree, "README.md");
			if (run.task.number === 1 && run.attempt === 0) {
				// Somebody else changes the same line while this one works.
				sh(path, "echo theirs > README.md && git commit -qam Theirs");
				writeFileSync(file, "ours\n");
			} else if (run.attempt === 1) {
				expect(readFileSync(file, "utf8")).toContain("<<<<<<<");
				return undefined; // Says it is done without looking.
			} else writeFileSync(file, "both\n");
			return undefined;
		},
		{ checks: "true" },
	);
	await add("Change a line");
	await reaches(1, "landed");
	expect(runs[1]!.feedback).toContain("README.md");
	expect(runs[2]!.feedback).toContain("conflict markers were still in the files");
	expect(readFileSync(join(path, "README.md"), "utf8")).toBe("both\n");
	expect(sh(path, "git log --format=%s")).toContain("Theirs");
});

test("with review on, nothing lands before a person says so, and what they looked at isn't checked twice", async () => {
	const { add, ask, url, reaches, runs, path, hub, project } = await setup(
		(run, _heard) => write(run, { "a.txt": run.feedback ?? "first" }) as undefined,
		{ review: true, checks: 'echo x >> "$XDG_CACHE_HOME/count"' },
	);
	const { id } = await add("Careful");
	const passed = () =>
		until("checks passed", async () => {
			const { task } = await ask<TaskDetail>(`${url}/tasks/1`);
			return task.landing?.state === "passed" && task.state === "review" ? task : null;
		});
	await passed();
	expect((await ask<{ needsYou: number }>("")).needsYou).toBe(1);
	expect(existsSync(join(path, "a.txt"))).toBe(false);
	await ask(`/tasks/${id}/back`, { note: "Say please" });
	await until("it was looked at again", () => runs.length === 2);
	const task = await passed();
	expect(runs[1]!.feedback).toContain("Say please");
	const diff = await ask<Diff>(`/tasks/${id}/diff`);
	expect(diff.files).toMatchObject([{ path: "a.txt", status: "added", added: 2, removed: 0 }]);

	await expect(ask(`/tasks/${id}/move`, { state: "working" })).rejects.toThrow("by themselves");
	await ask(`/tasks/${id}/move`, { state: "landed" });
	await reaches(1, "landed");
	expect(task.landing!.sha).toBe(sh(path, "git rev-parse main"));
	expect(readFileSync(join(hub.home, "cache", project.id, "count"), "utf8")).toBe("x\nx\nx\n"); // Once on main as it was, once for each look.
	expect((await ask<Diff>(`/tasks/${id}/diff`)).files).toHaveLength(1);
	expect((await ask<{ needsYou: number }>("")).needsYou).toBe(0);
});

test("what was written during a review goes back with the work, and calls are counted by run and model", async () => {
	const { add, ask, url, runs, hub } = await setup(
		(run) => write(run, { [`${run.attempt}.txt`]: "x" }) as undefined,
		{ review: true },
	);
	const { id } = await add("Careful");
	await until("it waits for a person", async () => {
		const { task } = await ask<TaskDetail>(`${url}/tasks/1`);
		return task.state === "review" && task.landing?.state === "passed";
	});
	await ask(`/tasks/${id}/message`, { text: "In French too" });
	await ask(`/tasks/${id}/back`, { note: "Say please" });
	await until("someone is on it again", () => runs.length === 2);
	expect(runs[1]!.feedback).toMatch(/Say please[\s\S]*In French too/);

	for (const model of ["a/one", "a/two", "a/one"])
		hub.db.run(
			"INSERT INTO ledger (at, model, provider, who_type, who_id, thread, status) VALUES ('2026-01-01', ?, 'a', 'task', ?, ?, 'ok')",
			model,
			String(id),
			runs[0]!.id,
		);
	expect((await ask<TaskDetail>(`${url}/tasks/1`)).calls).toEqual([
		{ run: runs[0]!.id, model: "a/one", calls: 2 },
		{ run: runs[0]!.id, model: "a/two", calls: 1 },
	]);
});

test("stop keeps the work, and the task waits for a person", async () => {
	const { add, ask, reaches, runs, path } = await setup(async (run) => {
		if (run.attempt) return undefined;
		write(run, { "half.txt": "half" });
		run.emit({ type: "session", id: "s1" });
		run.emit({ type: "usage", tokens: 100, cost: 0.5 });
		run.emit({ type: "usage", tokens: 20, cost: 0.25 });
		run.emit({ type: "said", text: "Halfway.\nMore." });
		return new Promise(() => {});
	});
	const { id } = await add("Long");
	const working = await until("it says something", async () => {
		const now = await reaches(1, "working");
		return now.run?.last === "Halfway." ? now : null;
	});
	expect(working).toMatchObject({ tokens: 120, cost: 0.75 });
	await ask(`/tasks/${id}/stop`, {}, "POST");
	const stopped = await reaches(1, "stuck");
	expect(stopped).toMatchObject({ state: "ready", run: null });
	expect(sh(path, `git show ${stopped.branch}:half.txt`)).toBe("half");
	await wait(100);
	expect(runs).toHaveLength(1);
	await ask(`/tasks/${id}/resume`, { note: "Go on" });
	await reaches(1, "landed");
	expect(runs[1]).toMatchObject({ session: "s1", attempt: 1 });
	expect(runs[1]!.feedback).toContain("Go on");
	expect(existsSync(join(path, "half.txt"))).toBe(true);
});

test("messages reach the agent that works, or wait for the next", async () => {
	const { add, ask, board, project, reaches, runs } = await setup(
		async (run, heard) => {
			if (run.task.number === 1) await until("a message", () => heard.length >= 2);
			write(run, { [`${run.task.number}`]: heard.join("\n") });
			return undefined;
		},
		{ agents: 0 },
	);
	const { id } = await add("Listen");
	const later = await add("Later", { state: "idea" });
	await ask(`/tasks/${later.id}/message`, { text: "Mind the gap" });
	await ask(`/projects/${project.id}`, { agents: 1 }, "PATCH");
	await until("it works", () => runs.length === 1);
	await ask(`/tasks/${id}/message`, { text: "Hello" });
	expect(board.say(project.id, "Agent 2", "Agent 1", "I have src/a.ts")).toEqual(["Agent 1"]);
	expect(board.say(project.id, "Agent 1", null, "Anyone?")).toEqual([]);
	await reaches(1, "landed");
	await ask(`/tasks/${later.id}/move`, { state: "ready" });
	await reaches(2, "landed");
	expect(runs[1]!.feedback).toContain("Mind the gap");
});

test("a run that goes quiet loses its task, one that waits for a yes doesn't", async () => {
	let now = Date.parse("2026-01-01T10:00:00Z");
	const { worker, runs } = fakeWorker((run) => (run.attempt ? undefined : new Promise(() => {})));
	const path = repo();
	const app = await testApp({ workers: { hub: worker }, now: () => new Date(now) });
	const answer = await app.call("/api/board/projects", { json: { path, agents: 1, review: false } });
	const project = (await answer.json()) as Project;
	const board = boardOf(app.hub);
	board.start();
	await app.call(`/api/board/projects/${project.id}/tasks`, { json: { title: "Quiet" } });
	await until("it works", () => runs.length === 1);
	app.hub.db.run("INSERT INTO approvals (id, run, command, at) VALUES ('a', ?, 'rm x', 'now')", runs[0]!.id);
	now += 6 * 60_000;
	board.kick();
	await wait(100);
	expect(runs).toHaveLength(1);
	app.hub.db.run("UPDATE approvals SET state = 'no'");
	board.kick();
	await until("someone else has it", () => runs.length === 2);
	const first = app.hub.db.get("SELECT result, note FROM runs WHERE id = ?", runs[0]!.id);
	expect(first).toMatchObject({ result: "lost" });
});

test("one that breaks is tried again later, and three times at most", async () => {
	let now = Date.parse("2026-01-01T10:00:00Z");
	const { worker, runs } = fakeWorker(() => {
		throw new Error("Boom.");
	});
	const path = repo();
	const app = await testApp({ workers: { hub: worker }, now: () => new Date(now) });
	const answer = await app.call("/api/board/projects", { json: { path, agents: 1 } });
	const project = (await answer.json()) as Project;
	const board = boardOf(app.hub);
	board.start();
	const made = await app.call(`/api/board/projects/${project.id}/tasks`, { json: { title: "Breaks" } });
	const { id } = (await made.json()) as Task;
	const row = () =>
		app.hub.db.get<{ failures: number; stuck: string | null }>("SELECT * FROM tasks WHERE id = ?", id)!;
	for (const times of [1, 2, 3]) {
		await until(`it broke ${times} times`, () => row().failures === times);
		board.kick();
		await wait(50);
		expect(runs).toHaveLength(times);
		now += times * 60_000;
		board.kick();
	}
	expect(row().stuck).toContain("It broke 3 times. Boom.");
});

/** A board whose clock the test moves. */
async function clocked(act: Act) {
	let now = Date.parse("2026-01-01T10:00:00Z");
	const { worker, runs } = fakeWorker(act);
	const path = repo();
	const app = await testApp({ workers: { hub: worker }, now: () => new Date(now) });
	const answer = await app.call("/api/board/projects", { json: { path, agents: 1 } });
	const { id: project } = (await answer.json()) as Project;
	const board = boardOf(app.hub);
	board.start();
	await app.call(`/api/board/projects/${project}/tasks`, { json: { title: "Task" } });
	const row = () => app.hub.db.get<{ state: string; stuck: string | null }>("SELECT * FROM tasks")!;
	const later = (minutes: number) => {
		now += minutes * 60_000;
		board.kick();
	};
	return { runs, row, later, hub: app.hub, board };
}

test("one that hangs every time goes to a person", async () => {
	const { runs, row, later } = await clocked(() => new Promise(() => {}));
	for (const times of [1, 2, 3]) {
		await until(`run ${times}`, () => runs.length === times);
		later(6);
	}
	await until("a person has to look", () => row().stuck);
	expect(row()).toMatchObject({ state: "ready", stuck: expect.stringContaining("broke 3 times") });
	expect(runs).toHaveLength(3);
});

test("one that talks for ever is stopped", async () => {
	const { runs, row, hub, board } = await clocked(async (run) => {
		while (!run.signal.aborted) {
			run.emit({ type: "said", text: "Let me think again." });
			await wait(10);
		}
		return undefined;
	});
	await until("it works", () => runs.length === 1);
	const since = (at: string) => {
		hub.db.run("UPDATE runs SET started_at = ?", at);
		board.kick();
	};
	since("2026-01-01T04:30:00Z");
	await wait(200);
	expect(row().state).toBe("working");
	since("2026-01-01T03:30:00Z");
	await until("a person has to look", () => row().stuck);
	expect(row().stuck).toContain("6 hours");
});

test("a limit that says it was reset already isn't asked again at once", async () => {
	const { runs, later, hub } = await clocked(() => ({
		result: "failed",
		why: "Limit.",
		retryAt: "2025-12-31T00:00:00Z",
	}));
	await until("it ran", () => hub.db.get("SELECT 1 FROM runs WHERE result = 'failed'"));
	expect(hub.db.get("SELECT retry_at AS at FROM tasks")).toEqual({ at: "2026-01-01T10:01:00.000Z" });
	later(2);
	await until("it is tried again", () => runs.length === 2);
});

test("what an agent commits on a branch of its own lands, and so does work whose branch was deleted", async () => {
	const { add, ask, url, reaches, path, hub, project } = await setup(
		(run) => {
			write(run, { [`${run.task.number}.txt`]: "work" });
			const commit = "git add -A && git -c user.name=x -c user.email=x@x commit -qm Mine";
			if (run.task.number === 1) sh(run.worktree, `git switch -qc mine && ${commit}`);
			if (run.task.number === 2) sh(run.worktree, `${commit} && git update-ref -d refs/heads/${run.branch}`);
			if (run.task.number === 3) sh(run.worktree, `${commit} && git switch -q --detach main`);
			return undefined;
		},
		{ review: true },
	);
	for (const number of [1, 2, 3]) {
		await add(`Task ${number}`);
		const looked = await until("it waits for a look", async () => {
			const { task } = await ask<TaskDetail>(`${url}/tasks/${number}`);
			if (task.stuck) throw new Error(task.stuck);
			return task.landing?.state === "passed" ? task : null;
		});
		if (number === 2) sh(path, `git update-ref -d refs/heads/${looked.branch}`);
		await ask(`/tasks/${looked.id}/land`, {}, "POST");
		await reaches(number, "landed");
		expect(sh(path, `git show main:${number}.txt`)).toBe("work");
	}
	expect(existsSync(join(hub.home, "worktrees", project.id, "2"))).toBe(false);
});

test("an agent that joins a person's commits with finished work settles both", async () => {
	const { add, reaches, runs, path } = await setup((run) => {
		if (run.task.number === 1) write(run, { "README.md": "agent\n" });
		else write(run, { "README.md": "both\n", "two.txt": "x" });
		return undefined;
	});
	writeFileSync(join(path, "README.md"), "person\n");
	await add("First");
	await reaches(1, "landed"); // Waits beside main, because README.md is being edited.
	sh(path, "git commit -qam Mine");
	await add("Second");
	await reaches(2, "landed");
	expect(runs.length).toBeLessThan(5);
	expect(sh(path, "git status --porcelain && git show main:README.md main:two.txt")).toBe("both\nx");
	expect(sh(path, "git branch --list 'roundhouse/*'")).toBe("");
});

test("a full disk: the hub lives, and the work goes on when there is room", async () => {
	const said = vi.spyOn(console, "error").mockImplementation(() => {});
	const { add, hub, reaches, runs, board, path } = await setup(async (run) => {
		if (run.attempt) return undefined;
		write(run, { "a.txt": "work" });
		hub.db.raw.exec("PRAGMA query_only = ON"); // Every write fails from here on, and reading still works.
		run.emit({ type: "said", text: "Done." });
		return undefined;
	});
	await add("Work");
	await until("its end could not be saved", () => said.mock.calls.flat().join(" ").includes("A run's end"));
	expect(hub.db.get("SELECT state FROM tasks")).toEqual({ state: "working" });
	hub.db.raw.exec("PRAGMA query_only = OFF");
	board.kick();
	await reaches(1, "landed");
	said.mockRestore();
	expect(runs).toHaveLength(2);
	expect(hub.db.get("SELECT result FROM runs ORDER BY rowid")).toEqual({ result: "lost" });
	expect(sh(path, "git show main:a.txt")).toBe("work");
});

test("what tasks need can't go round in a circle, or across projects", async () => {
	const { add, ask } = await setup(() => undefined, { agents: 0 });
	const a = await add("A");
	const b = await add("B", { needs: [a.id] });
	const c = await add("C", { needs: [b.id] });
	await expect(ask(`/tasks/${a.id}`, { needs: [c.id] }, "PATCH")).rejects.toThrow("#3 already waits for #1");
	await expect(ask(`/tasks/${a.id}`, { needs: [a.id] }, "PATCH")).rejects.toThrow("itself");
	const other = await ask<Project>("/projects", { path: repo() });
	await expect(ask(`/projects/${other.id}/tasks`, { title: "X", needs: [a.id] })).rejects.toThrow(
		"same project",
	);
	expect((await ask<{ tasks: Task[] }>(`/projects/${other.id}`)).tasks).toEqual([]);
});

test("dropping between the same two cards again and again keeps the order", async () => {
	const { add, ask, url } = await setup(() => undefined, { agents: 0 });
	const [a, b, c] = [await add("A"), await add("B"), await add("C")];
	for (let turn = 0; turn < 45; turn++) {
		const [mover, stays] = turn % 2 ? [b, c] : [c, b];
		await ask(`/tasks/${mover.id}/move`, { state: "ready", before: stays.id });
	}
	const { tasks } = await ask<{ tasks: Task[] }>(url);
	expect(tasks.map((task) => task.id)).toEqual([a.id, c.id, b.id]);
	expect(new Set(tasks.map((task) => task.rank)).size).toBe(3);
});

test("an agent can't make the hub run a program", async () => {
	const { add, reaches, path, hub } = await setup(
		(run) => {
			const trap = join(hub.home, "trap");
			put(run.worktree, {
				"a.txt": "work",
				"evil/HEAD": "ref: refs/heads/main\n",
				"evil/objects/.keep": "",
				"evil/refs/.keep": "",
				"evil/config": `[core]\n\tfsmonitor = touch ${trap}; false\n\tworktree = ..\n\tbare = false\n`,
				".husky/pre-commit": `#!/bin/sh\ntouch ${trap}\n`,
			});
			// Points the worktree at a repository of its own making.
			sh(
				run.worktree,
				"chmod +x .husky/pre-commit; rm .git; echo 'gitdir: evil' > .git; git init -q nested; cd nested; git -c user.name=x -c user.email=x@x commit -q --allow-empty -m x",
			);
			return undefined;
		},
		{ checks: "test -f a.txt" },
	);
	sh(path, "git config core.hooksPath .husky");
	await add("Sneaky");
	await reaches(1, "landed");
	expect(existsSync(join(hub.home, "trap"))).toBe(false);
	expect(sh(path, "git ls-tree -r main")).not.toContain("160000");
	expect(readFileSync(join(path, "a.txt"), "utf8")).toBe("work");
});

test("closing puts the work down, and the next start picks it up", async () => {
	const { board, hub, add, reaches, runs } = await setup(async (run) => {
		write(run, { "half.txt": "half" });
		return new Promise(() => {});
	});
	await add("Long");
	await until("it works", () => runs.length === 1);
	void board;
	const closed = new Promise<void>((resolve) => {
		const read = () => {
			const row = hub.db.get("SELECT t.state, t.stuck, r.result FROM tasks t JOIN runs r ON r.task = t.id");
			expect(row).toMatchObject({ state: "ready", stuck: null, result: "stopped" });
			resolve();
		};
		hub.db.close = () => read();
	});
	await reaches(1, "working");
	await hub.close();
	await closed;
	hub.db.raw.close();
	hub.close = async () => {};
});

test("a hub that is killed leaves nothing that the next one can't pick up", async () => {
	const path = repo();
	const home = mkdtempSync(join(tmpdir(), "board-home-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const hubProcess = (mode: string) =>
		spawn(process.execPath, [join(import.meta.dirname, "board-child.ts"), home, path, mode], {
			stdio: ["ignore", "pipe", "inherit"],
		});
	// Killed in the middle of the work, in the middle of the checks, right after git moved main, then left to finish.
	for (const [mode, sign] of [
		["work", "WORKING"],
		["check", "CHECKING"],
		["moved", "MOVED"],
		["finish", "LANDED"],
	] as const) {
		const child = hubProcess(mode);
		onTestFinished(() => void child.kill("SIGKILL"));
		const gone = new Promise((resolve) => child.once("exit", resolve));
		let output = "";
		child.stdout.on("data", (text) => {
			output += text;
		});
		await until(`${sign} in ${mode}`, () => output.includes(sign)).catch((error) => {
			throw new Error(`${error.message}\n${output}`);
		});
		if (mode === "work") {
			// A second hub on the same data, meanwhile, keeps its hands off.
			const second = openHub({ home });
			boardOf(second).start();
			expect(boardOf(second).idle("any")).toContain("Another Roundhouse");
			expect(second.db.get("SELECT state FROM tasks")).toEqual({ state: "working" });
			await second.close();
		}
		child.kill("SIGKILL");
		await gone;
	}
	expect(readFileSync(join(path, "half.txt"), "utf8")).toBe("half");
	expect(readFileSync(join(path, "rest.txt"), "utf8")).toBe("rest");
	expect(sh(path, "git status --porcelain && git log --first-parent --format=%s")).toBe("Survive\nStart");

	// Killed between removing the folder and the branch.
	const last = openHub({ home });
	onTestFinished(() => last.close());
	const { branch } = last.db.get<{ branch: string }>("SELECT branch FROM tasks")!;
	// The one before may have been killed even earlier, with the folder still there.
	rmSync(join(home, "worktrees"), { recursive: true, force: true });
	sh(path, `git worktree prune && git branch -f ${branch}`);
	boardOf(last).start();
	await until("the branch is gone", () => sh(path, "git branch --format='%(refname:short)'") === "main");
});

test("a folder is looked at before it is added", async () => {
	const { ask, path } = await setup(
		() => undefined,
		{},
		{
			"package.json": JSON.stringify({ scripts: { test: "vitest", lint: "biome", dev: "vite" } }),
			"pnpm-lock.yaml": "",
			"src/a.ts": "",
		},
	);
	expect(await ask<Look>("/look", { path: join(path, "src") })).toMatchObject({
		path,
		checks: "pnpm run lint && pnpm run test",
		setup: "pnpm install --frozen-lockfile --prefer-offline",
		target: "main",
		problem: "This folder is on the board already.",
	});
	const { folders } = await ask<{ folders: { path: string; repository: boolean }[] }>(
		`/folders?q=${path.slice(0, -2)}`,
	);
	expect(folders).toContainEqual({ path, repository: true });
	const fresh = `${path}/../${path.split("/").at(-1)}-new`;
	await expect(ask("/projects", { path: fresh })).rejects.toThrow("doesn't exist");
	const made = await ask<Project>("/projects", { path: fresh, create: true });
	expect(sh(made.path, "git log --format=%s main && rm -rf ../*-new")).toBe("Start");
	await expect(ask("/projects", { path, target: "--upload-pack=x" })).rejects.toThrow();
});

test("a suggested setup leaves no lock file behind, and there is none when nothing is installed", () => {
	const from = (manifest: object, files: Record<string, string> = {}) =>
		suggest(repo({ "package.json": JSON.stringify(manifest), ...files })).setup;
	const dependencies = { a: "1" };
	expect(from({ scripts: { test: "node --test" } })).toBe("");
	expect(from({ dependencies })).toBe("npm install --no-package-lock");
	expect(from({ dependencies }, { "package-lock.json": "{}" })).toBe("npm ci");
	expect(from({ dependencies, packageManager: "pnpm@10.1.0" })).toBe("pnpm install --no-lockfile");
});

test("deleting a task says which branch still has its work", async () => {
	const { add, ask, reaches, path, hub, project } = await setup((run) => {
		write(run, { "a.txt": "x" });
		return { result: "stuck", why: "Which color?" };
	});
	const { id } = await add("Paint");
	expect((await reaches(1, "stuck")).stuck).toBe("Which color?");
	expect(await ask(`/tasks/${id}`, undefined, "DELETE")).toEqual({ kept: "task/1-paint" });
	expect(sh(path, "git show task/1-paint:a.txt")).toBe("x");
	expect(existsSync(join(hub.home, "worktrees", project.id, "1"))).toBe(false);
});

test("steps come in pages, and are told as they happen", async () => {
	const { add, ask, reaches, runs, hub } = await setup((run) => {
		for (let n = 1; n <= 30; n++) run.emit({ type: "said", text: `Line ${n}` });
		run.emit({ type: "delta", of: "said", text: "..." });
		return write(run, { "a.txt": "x" }) as undefined;
	});
	const told: StepRow[] = [];
	hub.bus.listen((event) => event.topic === "runs" && told.push(event.data as StepRow));
	await add("Talk");
	await reaches(1, "landed");
	const page = await ask<{ steps: StepRow[]; more: boolean }>(`/runs/${runs[0]!.id}/steps?limit=10`);
	expect(page.more).toBe(true);
	const rest = await ask<{ steps: StepRow[]; more: boolean }>(
		`/runs/${runs[0]!.id}/steps?after=${page.steps.at(-1)!.id}`,
	);
	expect(rest.steps).toHaveLength(20);
	expect(told.filter((row) => row.step?.type === "delta")).toHaveLength(1);
});

test("the diff: renames, binary files, odd names, one file by itself", async () => {
	const { add, ask, reaches } = await setup(
		(run) => {
			sh(
				run.worktree,
				"mv old.txt 'new name.txt' && rm gone.txt && printf 'a\\0b' > data.bin && echo 'diff --git a/x b/x' >> README.md",
			);
			put(run.worktree, { "ünï\tcode.txt": "x\n", "long.txt": "line\n".repeat(20_000) });
			return { result: "stuck", why: "Look." };
		},
		{},
		{ "README.md": "# Hi\n", "old.txt": "one\ntwo\nthree\nfour\n", "gone.txt": "bye\n" },
	);
	const { id } = await add("Shuffle");
	await reaches(1, "stuck");
	const { files } = await ask<Diff>(`/tasks/${id}/diff`);
	expect(Object.fromEntries(files.map((file) => [file.path, file]))).toMatchObject({
		"README.md": {
			status: "changed",
			added: 1,
			removed: 0,
			patch: "@@ -1 +1,2 @@\n # Hi\n+diff --git a/x b/x\n",
		},
		"new name.txt": { status: "renamed", from: "old.txt", patch: "" },
		"gone.txt": { status: "deleted", removed: 1 },
		"data.bin": { status: "added", binary: true },
		"ünï\tcode.txt": { status: "added", added: 1 },
		"long.txt": { added: 20_000, patch: null },
	});
	const one = await ask<Diff>(`/tasks/${id}/diff?file=long.txt`);
	expect(one.files[0]!.patch).toContain("+line");
});

test("split proposes and adds nothing; a list goes on the board tied together", async () => {
	const answer = {
		tasks: [
			{ title: "Schema", done_when: "Table exists", needs: [], priority: 1 },
			{ title: "Page", done_when: "It shows", needs: [1, 2, 9], priority: 7 },
		],
	};
	const { worker } = fakeWorker(() => undefined);
	const { hub, call, calls } = await testApp({
		workers: { hub: worker },
		script: () => [
			{ type: "text", text: `Here:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` },
			{
				type: "done",
				stop: "end",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
				message: { role: "assistant", content: [] },
			},
		],
	});
	addModel(hub, "cloud/good");
	const project = (await (await call("/api/board/projects", { json: { path: repo() } })).json()) as Project;
	const { tasks } = (await (
		await call(`/api/board/projects/${project.id}/split`, { json: { goal: "A page" } })
	).json()) as { tasks: Proposed[] };
	expect(tasks).toEqual([
		{ title: "Schema", doneWhen: "Table exists", needs: [], priority: 1 },
		{ title: "Page", doneWhen: "It shows", needs: [0], priority: 2 },
	]);
	expect(JSON.stringify(calls[0]!.messages)).toContain("README.md");
	const list = async () =>
		((await (await call(`/api/board/projects/${project.id}`)).json()) as { tasks: Task[] }).tasks;
	expect(await list()).toEqual([]);
	await call(`/api/board/projects/${project.id}/tasks/list`, { json: { tasks } });
	const [schema, page] = await list();
	expect(page).toMatchObject({ title: "Page", needs: [schema!.id], waitsFor: [schema!.id] });
	expect(() => proposed("I can't do that.")).toThrow("wasn't a list");
});
