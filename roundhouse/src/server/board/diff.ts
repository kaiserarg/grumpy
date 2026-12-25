import { copyFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Diff, DiffFile } from "../../shared/board.ts";
import type { Hub } from "../hub.ts";
import { token } from "../secrets.ts";
import { branchSha, commonDir, git, treeAt } from "./git.ts";
import { projectBy, taskRow } from "./store.ts";
import { line, treePath } from "./worktrees.ts";

const largest = 60_000;
const together = 1_500_000;

/** What a task changes: what landed, or its branch against the target, with what isn't committed yet. */
export async function taskDiff(hub: Hub, id: number, file?: string): Promise<Diff> {
	const task = taskRow(hub, id);
	const project = projectBy(hub, task.project);
	const empty = { base: "", head: "", files: [] };
	if (task.landed_sha) {
		const row = hub.db.get<{ onto: string; head: string; sha: string }>(
			"SELECT onto, head, sha FROM landings WHERE task = ? AND state = 'landed' ORDER BY id DESC LIMIT 1",
			id,
		);
		if (!row || row.onto === row.sha) return empty;
		return diff(project.path, `${row.sha}^1`, row.sha, file);
	}
	if (!task.branch || !(await branchSha(project.path, task.branch))) return empty;
	const { tip } = await line(project);
	const tree = treeAt(await commonDir(project.path), treePath(hub, project.id, task.number));
	let head = task.branch;
	if (tree) {
		// Everything as it is on disk, through an index of our own, so the agent's isn't touched.
		const index = join(tree.gitDir, `look-${token()}`);
		const env = { GIT_INDEX_FILE: index };
		try {
			if (existsSync(join(tree.gitDir, "index"))) copyFileSync(join(tree.gitDir, "index"), index);
			await git(["add", "--all"], { in: tree, env });
			head = await git(["write-tree"], { in: tree, env });
		} finally {
			for (const path of [index, `${index}.lock`]) rmSync(path, { force: true });
		}
	}
	const base = await git(["merge-base", tip, `refs/heads/${task.branch}`], { in: project.path });
	return diff(project.path, base, head, file);
}

const kinds: Record<string, DiffFile["status"]> = { A: "added", D: "deleted", R: "renamed", C: "added" };

export async function diff(folder: string, base: string, head: string, file?: string): Promise<Diff> {
	const read = (...how: string[]) =>
		git(
			["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", ...how, base, head].concat(
				file ? ["--", `:(top,literal)${file}`] : [],
			),
			{ in: folder },
		);
	const [raw, counts, patches] = await Promise.all([
		read("--raw", "-z"),
		read("--numstat", "-z"),
		read("--patch"),
	]);
	const files: DiffFile[] = [];
	const names = raw.split("\0");
	for (let index = 0; index + 1 < names.length; ) {
		const letter = names[index++]!.split(" ").at(-1)![0]!;
		const from = names[index++]!;
		const two = letter === "R" || letter === "C";
		const path = two ? names[index++]! : from;
		files.push({
			path,
			from: letter === "R" ? from : null,
			status: kinds[letter] ?? "changed",
			added: 0,
			removed: 0,
			binary: false,
			patch: null,
		});
	}
	// Added, removed, path; for a rename an empty path, and then both names.
	const numbers = counts.split("\0");
	for (let index = 0, at = 0; index < numbers.length && at < files.length; at++) {
		const [added, removed, path] = numbers[index++]!.split("\t");
		if (path === "") index += 2;
		files[at]!.binary = added === "-";
		files[at]!.added = Number(added) || 0;
		files[at]!.removed = Number(removed) || 0;
	}
	// Lines of a file always start with a space, + or -, so this can only be a header.
	const parts = patches.split(/^(?=diff --git )/m).filter(Boolean);
	if (parts.length === files.length) {
		let total = 0;
		for (const [index, part] of parts.entries()) {
			const start = part.search(/^@@ /m);
			const patch = start === -1 ? "" : part.slice(start);
			if (!file && (patch.length > largest || total + patch.length > together)) continue;
			total += patch.length;
			files[index]!.patch = patch;
		}
	}
	return { base, head, files };
}
