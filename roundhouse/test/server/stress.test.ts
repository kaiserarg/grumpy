// Many pretend agents on one project, a person who works on it too, and a hub that is killed again and again.
// STRESS_TASKS, STRESS_AGENTS, STRESS_KILLS and STRESS_SEED make it larger or different.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, onTestFinished, test } from "vitest";
import { Db } from "../../src/server/db.ts";
import { repo, sh, until } from "./board.ts";

const setting = (name: string, usual: number) => Number(process.env[`STRESS_${name}`] ?? usual);
const [tasks, agents, kills] = [setting("TASKS", 9), setting("AGENTS", 5), setting("KILLS", 3)];
/** It takes a loaded machine ten seconds a task, and a free one two. */
const patience = 120_000 + tasks * 20_000;

test(
	`${tasks} tasks, ${agents} agents, ${kills} kills: nothing lost, nothing unchecked, nothing left`,
	async () => {
		let seed = setting("SEED", 1);
		const random = () => {
			seed = (seed * 1103515245 + 12345) % 2 ** 31;
			return seed / 2 ** 31;
		};
		const path = repo({ "list.txt": "", "mine.txt": "" });
		const home = mkdtempSync(join(tmpdir(), "stress-home-"));
		onTestFinished(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
		// Says which commit it passed on. The sleep has this test's own number, to find it if it lives on.
		const mark = `61.${process.pid}`;
		const checks = `test ! -e broken && ! grep -q '<<<<' list.txt && (sleep ${mark} & sleep 0.2) && git rev-parse HEAD >> "$XDG_CACHE_HOME/passed"`;
		const start = () => {
			const child = spawn(
				process.execPath,
				[join(import.meta.dirname, "stress-child.ts"), home, path, String(tasks), String(agents), checks],
				{ stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_NO_WARNINGS: "1" } },
			);
			let output = "";
			for (const stream of [child.stdout, child.stderr])
				stream.on("data", (text) => {
					output += text;
				});
			const gone = new Promise((resolve) => child.once("exit", resolve));
			onTestFinished(() => void child.kill("SIGKILL"));
			return { child, gone, output: () => output };
		};
		const left = () =>
			sh(path, "ps -eo pid,ppid,pgid,stat,args")
				.split("\n")
				.filter((line) => line.includes(`sleep ${mark}`) && !line.includes("grep"));

		let mine = 0;
		for (let kill = 0; kill < kills; kill++) {
			const { child, gone, output } = start();
			await until("the hub has begun", () => existsSync(join(home, "roundhouse.db")));
			// Any moment, and every other time in the middle of the checks.
			if (kill % 2) await until("checks run", () => output().includes("CHECKING") || child.exitCode !== null);
			else await wait(300 + random() * 3000);
			// The person goes on working in the same folder.
			sh(path, `echo ${++mine} >> mine.txt && git commit -qm 'Mine ${mine}' mine.txt || true`);
			await wait(random() * (kill % 2 ? 100 : 500));
			expect(child.exitCode, output()).toBeNull();
			child.kill("SIGKILL");
			await gone;
			await until("everything it started is gone", () => !left().length, 5000).catch((error) => {
				throw new Error(`${error.message}\n${left().join("\n")}`);
			});
		}
		const { child, gone, output } = start();
		const see = () => {
			const db = new Db(join(home, "roundhouse.db"));
			const all = db.all<{ number: number; title: string; state: string; stuck: string | null; sha: string }>(
				"SELECT number, title, state, stuck, landed_sha AS sha FROM tasks ORDER BY number",
			);
			const project = db.get<{ id: string }>("SELECT id FROM projects")!.id;
			db.close();
			return { all, project };
		};
		await until("all is quiet", () => output().includes("QUIET") || child.exitCode !== null, patience).catch(
			(error) => {
				throw new Error(`${error.message}\n${output()}\n${JSON.stringify(see().all, null, 1)}`);
			},
		);
		expect(child.exitCode, output()).toBeNull();
		child.kill("SIGTERM");
		await gone;
		expect(output().replace(/(QUIET|CHECKING)\n/g, "")).toBe("");

		const { all, project } = see();
		const never = all.filter((task) => task.title.includes("never right"));
		const landed = all.filter((task) => !never.includes(task));
		expect(landed.filter((task) => task.state !== "landed" || task.stuck)).toEqual([]);
		expect(never.filter((task) => task.state !== "ready" || !task.stuck?.includes("came back"))).toEqual([]);

		// Everybody's work is there, once.
		const numbers = landed.map((task) => task.number);
		expect(sh(path, "git status --porcelain")).toBe("");
		const list = readFileSync(join(path, "list.txt"), "utf8").trim().split("\n");
		expect(list.map((line) => Number(line.slice(5))).sort((a, b) => a - b)).toEqual(numbers);
		for (const number of numbers)
			expect(readFileSync(join(path, `${number}.txt`), "utf8")).toBe(`${number}\n`);
		expect(readFileSync(join(path, "mine.txt"), "utf8").trim().split("\n")).toHaveLength(mine);

		// Whatever the hub put on main is a commit that the checks passed on.
		const passed = new Set(readFileSync(join(home, "cache", project, "passed"), "utf8").split("\n"));
		const made = sh(path, "git log --first-parent --format='%H %cn' main")
			.split("\n")
			.filter((line) => line.endsWith("Board (Roundhouse)"));
		expect(made.length).toBeGreaterThanOrEqual(landed.length);
		expect(made.filter((line) => !passed.has(line.split(" ")[0]!))).toEqual([]);

		// Only what waits for a person still has a branch and a worktree.
		expect(readdirSync(join(home, "worktrees", project)).sort()).toEqual(
			[...never.map((task) => String(task.number)), "landing"].sort(),
		);
		const ours = sh(path, "git branch --list 'task/*' 'roundhouse/*' --format='%(refname:short)'");
		expect(ours.split("\n").filter(Boolean)).toHaveLength(never.length);
		expect(left()).toEqual([]);
	},
	patience * 1.5,
);
