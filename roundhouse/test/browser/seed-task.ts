// A project with a real repository and a task in every state, for the task page.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Hub } from "../../src/server/hub.ts";
import type { Step } from "../../src/shared/board.ts";

const resume = `import { open, stat } from "node:fs/promises";

/** Where a download goes on from. */
export async function startAt(path: string): Promise<number> {
	const found = await stat(path).catch(() => null);
	return found ? found.size : 0;
}

export async function append(path: string, chunk: Buffer, at: number) {
	const file = await open(path, "r+");
	await file.write(chunk, 0, chunk.length, at);
	await file.close();
}
`;
const queue = Array.from({ length: 40 }, (_, i) => `export const step${i} = ${i};`).join("\n");

type Repository = { path: string; base: string; head: string };
let repository: Repository | undefined;

/** Git takes most of the time a hub's data needs, so the repository is made once, and copied for each. */
function makeRepository(): Repository {
	const path = join(mkdtempSync(join(tmpdir(), "roundhouse-downloads-")), "downloads");
	mkdirSync(path);
	const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" };
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=Seed", "-c", "user.email=seed@example.com", ...args], {
			cwd: path,
			env,
			encoding: "utf8",
		}).trim();
	const put = (files: Record<string, string>) => {
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(path, name)), { recursive: true });
			writeFileSync(join(path, name), text);
		}
		git("add", "-A");
	};
	git("init", "-q", "-b", "main");
	put({ "src/resume.ts": resume, "src/queue.ts": `${queue}\n`, "docs/usage.md": "# Usage\n\nStart it.\n" });
	git("commit", "-q", "-m", "Start");
	const base = git("rev-parse", "HEAD");
	git("switch", "-q", "-c", "task/3-check-a-file-before-going-on");
	git("mv", "docs/usage.md", "docs/using.md");
	put({
		"src/resume.ts": resume
			.replace(
				"/** Where a download goes on from. */",
				"/** Where a download goes on from: after the last block whose hash was right. */",
			)
			.replace("return found ? found.size : 0;", "return found ? wholeBlocks(found.size) : 0;")
			.replace(
				"export async function append",
				"const block = 1 << 20;\nconst wholeBlocks = (bytes: number) => bytes - (bytes % block);\n\nexport async function append",
			),
		"src/queue.ts": `${queue.replaceAll("export const", "export let")}\n`,
		"test/resume.test.ts": `import { expect, it } from "vitest";\nimport { startAt } from "../src/resume.ts";\n\nit("starts at nothing when there is no file", async () => {\n\texpect(await startAt("/nowhere")).toBe(0);\n});\n`,
		"src/tables.ts": `${Array.from({ length: 600 }, (_, i) => `export const row${i} = [${i}, ${i * 7}];`).join("\n")}\n`,
	});
	git("commit", "-q", "-m", "Check a file before going on");
	const head = git("rev-parse", "HEAD");
	git("switch", "-q", "main");
	return { path, base, head };
}

export function seedTasks(hub: Hub) {
	repository ??= makeRepository();
	const { base, head } = repository;
	const path = join(hub.home, "downloads");
	cpSync(repository.path, path, { recursive: true });

	const now = hub.now().getTime();
	const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
	hub.db.run(
		`INSERT INTO projects (id, name, path, checks, setup, agents, created_at)
		VALUES ('downloads', 'Downloads', ?, 'pnpm check', 'pnpm install', 0, ?)`,
		path,
		ago(9000),
	);
	const task = (
		number: number,
		title: string,
		state: string,
		more: Record<string, string | number | null>,
	) => {
		const all = {
			project: "downloads",
			number,
			title,
			state,
			rank: number,
			created_at: ago(4000 - number),
			updated_at: ago(30),
			...more,
		};
		const names = Object.keys(all);
		return hub.db.run(
			`INSERT INTO tasks (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
			...Object.values(all),
		).id;
	};
	const run = (
		id: string,
		of: number,
		agent: string,
		model: string,
		start: number,
		end: number | null,
		result: string | null,
		note: string | null,
		tokens: number,
		cost: number,
		steps: Step[],
	) => {
		hub.db.run(
			`INSERT INTO runs (id, task, agent, worker, model, started_at, beat_at, ended_at, result, note, tokens, cost)
			VALUES (?, ?, ?, 'hub', ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			of,
			agent,
			model,
			ago(start),
			ago(end ?? 0),
			end === null ? null : ago(end),
			result,
			note,
			tokens,
			cost,
		);
		const length = (start - (end ?? 0)) / Math.max(1, steps.length);
		hub.db.tx(() => {
			for (const [index, step] of steps.entries()) {
				hub.db.run(
					"INSERT INTO run_events (run, at, body) VALUES (?, ?, ?)",
					id,
					ago(start - index * length),
					JSON.stringify(step),
				);
			}
		});
	};
	const landing = (
		of: number,
		by: string,
		state: string,
		start: number,
		more: Record<string, string | number>,
	) => {
		const all = {
			project: "downloads",
			task: of,
			run: by,
			land: 0,
			state,
			created_at: ago(start),
			started_at: ago(start),
			ended_at: ago(start - 2),
			...more,
		};
		const names = Object.keys(all);
		hub.db.run(
			`INSERT INTO landings (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
			...Object.values(all),
		);
	};
	let calls = 0;
	const tool = (
		kind: Extract<Step, { type: "tool" }>["kind"],
		title: string,
		output: string,
		ok = true,
		code?: number,
	): Step[] => {
		const id = `t${++calls}`;
		return [
			{ type: "tool", id, kind, title },
			{ type: "tool_done", id, ok, output, code },
		];
	};
	const opus = "anthropic/claude-opus-5-6";
	const haiku = "anthropic/claude-haiku-5-5";

	const first = task(1, "Go on with a download after the connection breaks", "landed", {
		landed_sha: base,
		done_when: "A download that breaks goes on from where it was.",
		updated_at: ago(2000),
	});
	const many: Step[] = [{ type: "model", model: haiku }];
	for (let index = 0; many.length < 5000; index++) {
		many.push(
			...tool("command", `node measure.ts --round ${index}`, `round ${index}: ${(index * 37) % 90} MB/s`),
		);
		if (index % 5 === 0) many.push({ type: "said", text: `Round ${index} is in line with the ones before.` });
	}
	run(
		"run-1",
		first,
		"Agent 1",
		haiku,
		2100,
		2010,
		"done",
		"Downloads go on after a break.",
		412_000,
		0.31,
		many,
	);
	landing(first, "run-1", "landed", 2005, {
		land: 1,
		sha: base,
		onto: base,
		output: "Tests  12 passed (12)\n",
	});

	const working = task(2, "Let people pause a download, and say how long it still takes", "working", {
		done_when:
			"- Pause and Go on, on the row of a download.\n- The time left is about right within ten seconds, and never jumps by more than half.\n- Paused downloads stay paused after a restart.",
		branch: "task/2-pause",
		base_sha: base,
	});
	run("run-2", working, "Agent 1", opus, 14, null, null, null, 184_300, 1.42, [
		{ type: "note", text: "Setting up" },
		...tool("command", "pnpm install", "Done in 4.5s using pnpm v10.28.0"),
		{ type: "model", model: opus, why: "Best at code for you" },
		{ type: "thinking", text: "The queue holds the state of each download. Pausing is a state, not a flag." },
		{ type: "said", text: "I'll look at how downloads are kept before I add a state for paused ones." },
		...tool("read", "Read src/queue.ts", queue),
		...tool("read", "Read src/resume.ts", resume),
		...tool("read", "Search for startAt", "src/resume.ts:4"),
		{
			type: "said",
			text: "A download is a file and a position. I'll keep `paused` beside the position, so a restart finds it.",
		},
		{ type: "tool", id: "edit-1", kind: "edit", title: "Edit src/resume.ts" },
		{
			type: "edit",
			id: "edit-1",
			path: "src/resume.ts",
			diff: "@@ -4,4 +4,5 @@\n export async function startAt(path: string): Promise<number> {\n-\tconst found = await stat(path).catch(() => null);\n+\tif (await paused(path)) return -1;\n+\tconst found = await stat(path).catch(() => undefined);\n \treturn found ? found.size : 0;\n }\n",
		},
		{ type: "tool_done", id: "edit-1", ok: true, output: "Changed src/resume.ts" },
		...tool(
			"command",
			"pnpm vitest run test/resume.test.ts",
			"\u001b[31mFAIL\u001b[39m test/resume.test.ts\n\nReferenceError: paused is not defined\n    at startAt (src/resume.ts:5:2)\n\nTests  1 failed (1)",
			false,
			1,
		),
		{ type: "message", from: "person", text: "Keep the word Pause on the button, not an icon alone." },
		{
			type: "said",
			text: "Will do: the button says Pause, then Go on. `paused` is missing, I'll write it now.",
		},
		{ type: "approval", id: "ask-1", command: "pnpm add -D fake-timers" },
	]);
	hub.db.run(
		"INSERT INTO approvals (id, run, command, why, at) VALUES ('ask-1', 'run-2', 'pnpm add -D fake-timers', ?, ?)",
		"The test for the time left has to move the clock.",
		ago(1),
	);

	const review = task(3, "Check the end of a file before going on with it", "review", {
		done_when: "A file that ends in the middle of a block goes on from the block's start.",
		branch: "task/3-check-a-file-before-going-on",
		base_sha: base,
	});
	run("run-3a", review, "Agent 2", haiku, 240, 215, "done", "Blocks are checked.", 96_000, 0.05, [
		{ type: "said", text: "Done: it looks at whole blocks only." },
	]);
	landing(review, "run-3a", "failed", 214, {
		reason: "checks",
		output:
			"> pnpm check\n\n test/resume.test.ts\n   \u2713 starts at nothing when there is no file\n   \u00d7 starts at the block's start\n\nAssertionError: expected 1572864 to be 1048576\n\n Tests  1 failed | 1 passed (2)\n",
	});
	run(
		"run-3b",
		review,
		"Agent 2",
		opus,
		200,
		171,
		"done",
		"It goes on from the last whole block. A test covers a file cut in the middle.",
		221_000,
		1.87,
		[
			{ type: "note", text: "Its checks failed, so it goes on from there" },
			{
				type: "said",
				text: "The rounding was the wrong way. Fixed, with a test for a file cut in the middle.",
			},
		],
	);
	landing(review, "run-3b", "passed", 170, {
		sha: head,
		onto: base,
		output: "> pnpm check\n\n Tests  2 passed (2)\n",
	});

	const stuck = task(4, "Download from a mirror when the first address is slow", "ready", {
		done_when: "Faster of two addresses is used.",
		stuck:
			"There are two mirror lists in the repository, and they disagree. Which one counts: docs/mirrors.md or src/mirrors.json?",
	});
	run("run-4", stuck, "Agent 3", opus, 90, 84, "stuck", "Which mirror list counts?", 31_000, 0.2, [
		...tool("read", "Read docs/mirrors.md", "one"),
		{ type: "said", text: "The two lists disagree, and nothing says which one is right." },
	]);

	const small = task(7, "Say which mirror a file came from", "review", {
		branch: "task/3-check-a-file-before-going-on",
		base_sha: base,
	});
	run("run-7", small, "Agent 1", haiku, 60, 50, "done", "It says so.", 12_000, 0.01, [
		{ type: "said", text: "Done." },
	]);
	landing(small, "run-7", "passed", 49, { sha: head, onto: base, output: "Tests  2 passed (2)\n" });
	for (const [by, model, times] of [
		["run-3a", haiku, 14],
		["run-3b", opus, 21],
		["run-3b", haiku, 3],
	] as const) {
		for (let index = 0; index < times; index++) {
			// Long ago and without an answer: they count as calls, and stay out of what other pages show.
			hub.db.run(
				`INSERT INTO ledger (at, model, provider, who_type, who_id, project, thread, kind, status)
				VALUES (?, ?, 'anthropic', 'task', ?, 'downloads', ?, 'agent', 'stopped')`,
				ago(70 * 24 * 60),
				model,
				String(review),
				by,
			);
		}
	}

	const waits = task(5, "Show downloads in the menu bar", "ready", {});
	hub.db.run("INSERT INTO task_needs (task, needs) VALUES (?, ?), (?, ?)", waits, working, waits, first);
	task(6, "Limit the speed while a call is on", "idea", {});
}
