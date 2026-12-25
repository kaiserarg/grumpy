// The agent with a real small model on llama-server. LAB is a folder with bin/llama-server and gguf/*.gguf.
// Whether a model this small gets the task right varies, so this only insists that the run ends in order.
// LAB_MODEL picks the file, LAB_LIVE=1 shows the transcript as it happens.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { hubWorker } from "../../src/server/agents/loop.ts";
import { openHub } from "../../src/server/hub.ts";
import type { Project, Step, Task } from "../../src/shared/board.ts";
import { addModel, testHub } from "./helpers.ts";

const lab = process.env.LAB;
const file = process.env.LAB_MODEL ?? "Qwen3-0.6B-Q8_0.gguf";
const minutes = Number(process.env.LAB_MINUTES ?? 9);

test.skipIf(!lab)(
	`a tiny task with ${file}`,
	async () => {
		const port = await new Promise<number>((done) => {
			const probe = createServer().listen(0, "127.0.0.1", () => {
				const { port } = probe.address() as { port: number };
				probe.close(() => done(port));
			});
		});
		const args = ["-m", `${lab}/gguf/${file}`, "--host", "127.0.0.1", "--port", String(port)];
		const server = spawn(
			`${lab}/bin/llama-server`,
			[...args, "-c", "16384", "-np", "1", "-t", "2", "--jinja"],
			{
				stdio: "ignore",
			},
		);
		onTestFinished(() => void server.kill());

		const { hub } = testHub();
		// testHub pretends to be a provider; this needs the real adapter.
		const real = openHub({ memory: true, home: join(hub.home, "real") });
		onTestFinished(() => real.close());
		hub.adapters.openai = real.adapters.openai;
		hub.db.run("UPDATE providers SET base_url = ? WHERE id = 'home'", `http://127.0.0.1:${port}/v1`);
		addModel(hub, "home/qwen", { context: 16_384, maxOutput: null, tier: 1, thinking: true });

		const path = join(hub.home, "repo");
		const worktree = join(hub.home, "worktrees", "p", "1");
		mkdirSync(path);
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", path, ...args])
				.toString()
				.trim();
		git("init", "-q", "-b", "main");
		writeFileSync(
			join(path, "package.json"),
			'{ "name": "sums", "type": "module", "scripts": { "test": "node --test" } }\n',
		);
		writeFileSync(join(path, "math.js"), "export function add(a, b) {\n\treturn a + b;\n}\n");
		writeFileSync(
			join(path, "math.test.js"),
			'import assert from "node:assert";\nimport { test } from "node:test";\nimport { add } from "./math.js";\n\ntest("adds", () => {\n\tassert.equal(add(1, 2), 3);\n});\n',
		);
		git("add", ".");
		git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
		git("worktree", "add", "-qb", "task/1", worktree);
		hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Sums', ?, '')", path);
		hub.db.run(
			"INSERT INTO tasks (id, project, number, title, created_at, updated_at) VALUES (1, 'p', 1, 't', '', '')",
		);
		hub.db.run(
			"INSERT INTO runs (id, task, agent, worker, started_at, beat_at) VALUES ('r', 1, 'Agent 1', 'hub', '', '')",
		);
		const steps: Step[] = [];
		const working = hubWorker.start(hub, {
			...{
				id: "r",
				agent: "Agent 1",
				worktree,
				branch: "task/1",
				base: git("rev-parse", "main"),
				model: "auto",
			},
			...{ attempt: 0, returned: 0, session: null, feedback: null },
			project: {
				...{ id: "p", name: "Sums", path, target: "main", checks: "node --test", setup: "", brief: "" },
				...{ agents: 1, worker: "hub", model: "auto", review: true, network: false, checkMinutes: 2 },
			} as Project,
			task: {
				...{ id: 1, project: "p", number: 1, title: "Add a multiply function to math.js" },
				doneWhen: "math.js exports multiply(a, b), and math.test.js has a test for it that passes.",
			} as Task,
			signal: AbortSignal.timeout((minutes - 1) * 60_000),
			emit: (step) => {
				steps.push(step);
				if (process.env.LAB_LIVE)
					process.stderr.write(
						step.type === "delta"
							? step.text
							: `\n${Math.round(performance.now() / 1000)}s ${JSON.stringify(step).slice(0, 1200)}\n`,
					);
			},
			beat: () => {},
		});
		const ended = await working.done;
		if (process.env.LAB_LIVE)
			process.stderr.write(`\n${JSON.stringify(ended)}\n${execFileSync("git", ["-C", worktree, "diff"])}\n`);
		expect(steps.some((step) => step.type === "tool")).toBe(true);
		expect(["done", "stuck", "stopped"]).toContain(ended.result);
	},
	minutes * 60_000,
);
