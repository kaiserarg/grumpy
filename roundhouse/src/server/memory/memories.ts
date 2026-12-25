// One open Crosstie per project. A repository that has no memory yet gets one the first time something is written.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type By, type Crosstie, open } from "crosstie";
import type { Commit, Line, MemoryProject } from "../../shared/memory.ts";
import type { Hub } from "../hub.ts";

type Opened = { path: string; memory: Promise<Crosstie> };
const all = new WeakMap<Hub, Map<string, Opened>>();

export const person: By = { agent: "You", trust: "person" };

export const projects = (hub: Hub) =>
	hub.db.all<MemoryProject>("SELECT id, name, path FROM projects ORDER BY created_at, id");

/** The memory of a project's own folder. Agents in worktrees open theirs there: same log, another commit. */
export function memoryOf(hub: Hub, project: MemoryProject): Promise<Crosstie> {
	let mine = all.get(hub);
	if (!mine) {
		mine = new Map();
		all.set(hub, mine);
		const opened = mine;
		hub.onClose(async () => {
			for (const id of [...opened.keys()]) await forget(opened, id);
		});
	}
	const known = mine.get(project.id);
	if (known?.path === project.path) return known.memory;
	if (known) void forget(mine, project.id);
	const here = mine;
	const memory = open(project.path).then((opened) => {
		opened.watch(() => hub.bus.tell("memory", project.id));
		return opened;
	});
	here.set(project.id, { path: project.path, memory });
	// The folder may be back the next time.
	memory.catch(() => here.get(project.id)?.memory === memory && here.delete(project.id));
	return memory;
}
async function forget(opened: Map<string, Opened>, id: string) {
	const { memory } = opened.get(id)!;
	opened.delete(id);
	await memory.then(
		(crosstie) => crosstie.close(),
		() => {},
	);
}

const run = promisify(execFile);
const git = async (path: string, ...args: string[]) =>
	(await run("git", ["-c", "core.fsmonitor=false", ...args], { cwd: path, maxBuffer: 1 << 26 })).stdout;

/** Whether something was ever written down about it. Doesn't open the memory. */
export const isKnown = (path: string): Promise<boolean> =>
	git(path, "show-ref", "--verify", "--quiet", "refs/crosstie/log").then(
		() => true,
		() => false,
	);

const STOPS = 60;

/** The recent commits of a branch. Along first parents: a merge is one stop, not all that came with it. */
export async function lineOf(path: string, asked?: string): Promise<Line | null> {
	const [refs, head] = await Promise.all([
		git(
			path,
			"for-each-ref",
			"--sort=-committerdate",
			"--count=200",
			"--format=%(refname:lstrip=2)",
			"refs/heads",
		),
		git(path, "symbolic-ref", "--short", "-q", "HEAD").catch(() => ""),
	]);
	const branches = refs.split("\n").filter(Boolean);
	const current = head.trim() || null;
	const branch = asked ?? current;
	if (branch !== null && !branches.includes(branch)) {
		if (asked) return null;
		return { branches, current, branch, commits: [], more: false };
	}
	const log = await git(
		path,
		"log",
		"--first-parent",
		"--no-show-signature",
		`--max-count=${STOPS + 1}`,
		"--format=%H%x1f%cI%x1f%s",
		branch === null ? "HEAD" : `refs/heads/${branch}`,
		"--",
	);
	const commits = log
		.split("\n")
		.filter(Boolean)
		.map((line): Commit => {
			const [id, on, ...subject] = line.split("\x1f") as [string, string, ...string[]];
			return { id, on, subject: subject.join(" ") };
		});
	return {
		branches,
		current,
		branch,
		commits: commits.slice(0, STOPS).reverse(),
		more: commits.length > STOPS,
	};
}
