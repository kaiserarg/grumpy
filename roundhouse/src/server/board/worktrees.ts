// A task's own copy of the project, on a branch of its own. The person's folder is never written to, with one
// exception: when finished work lands and the target branch is checked out there without changes, it moves forward.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { Hub } from "../hub.ts";
import { removeFolder } from "../remove.ts";
import {
	addAll,
	branchSha,
	checkouts,
	commonDir,
	contains,
	git,
	gitCode,
	leaveSubmodules,
	sha,
	submodules,
	type Tree,
	tracked,
	treeAt,
} from "./git.ts";

export const treePath = (hub: Hub, project: string, name: string | number) =>
	join(hub.home, "worktrees", project, String(name));

export function branchName(task: { number: number; title: string }): string {
	const words = task.title
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, 40)
		.replace(/^-+|-+$/g, "");
	return `task/${task.number}${words ? `-${words}` : ""}`;
}

/** Finished work that can't move the target branch yet, because the person has changes on it, waits here. */
export const besideName = (target: string) => `roundhouse/${target}`;

/**
 * Where work starts and lands: the target branch, or the branch beside it when that is ahead.
 * `apart`: the person committed to the target meanwhile, so each has something the other hasn't.
 */
export type Line = { target: string; tip: string; beside: string | null; apart: boolean };
export async function line(project: { path: string; target: string }): Promise<Line> {
	const target = await branchSha(project.path, project.target);
	if (!target) throw new Error(`There is no branch ${project.target} in ${project.path}.`);
	const beside = await branchSha(project.path, besideName(project.target));
	if (!beside || (await contains(project.path, target, beside))) {
		return { target, tip: target, beside, apart: false };
	}
	return { target, tip: beside, beside, apart: !(await contains(project.path, beside, target)) };
}

/**
 * Makes `to` the project's newest state. `to` has to contain everything in `from`.
 * "again": the target moved meanwhile, so the merge has to be made again. A string: it waits beside the target, and why.
 */
export async function publish(
	project: { path: string; target: string },
	to: string,
	from: Line,
): Promise<"moved" | "again" | { waits: string }> {
	const { path, target } = project;
	const ref = `refs/heads/${target}`;
	const besideRef = `refs/heads/${besideName(target)}`;
	const zero = "0".repeat(to.length);
	if ((await branchSha(path, target)) !== from.target) return "again";

	const places = await checkouts(path, target);
	let waits: string | null = null;
	if (places.length === 0) {
		if ((await gitCode(["update-ref", ref, to, from.target], { in: path, ok: [1, 128] })).code !== 0)
			return "again";
	} else {
		const place = places[0]!;
		// Files git doesn't know don't count: the merge itself refuses to write over one.
		const clean =
			places.length === 1 && !place.busy && (await git(["status", ...tracked], { in: place.path })) === "";
		if (!clean && places.length === 1 && !place.busy && (await holds(place.path, to))) {
			// A person's commit at the very moment our merge ran: git had written the files, and then couldn't move
			// the branch. They are what is about to land, to the letter, so only the branch has to follow.
			if ((await gitCode(["update-ref", ref, to, from.target], { in: path, ok: [1, 128] })).code !== 0)
				return "again";
		} else if (!clean) waits = `${place.path} has changes that aren't committed`;
		else {
			const head = (await gitCode(["symbolic-ref", "--quiet", "HEAD"], { in: place.path, ok: [1] })).out;
			if (head !== ref) return "again";
			try {
				await git(["merge", "--ff-only", "--quiet", to], { in: place.path });
			} catch (error) {
				if ((await branchSha(path, target)) !== from.target) return "again";
				waits = `git could not update ${place.path} (${error instanceof Error ? error.message.slice(0, 300) : error})`;
			}
		}
	}
	if (waits) {
		const made = await gitCode(["update-ref", besideRef, to, from.beside ?? zero], {
			in: path,
			ok: [1, 128],
		});
		if (made.code !== 0) return "again";
		return {
			waits: `${waits}, so finished work waits on the branch ${besideName(target)}. Commit or stash them, and ${target} moves forward by itself.`,
		};
	}
	if (from.beside) await gitCode(["update-ref", "-d", besideRef, from.beside], { in: path, ok: [1, 128] });
	return "moved";
}

/** Whether the index and the files git knows are exactly those of `commit`. */
async function holds(folder: string, commit: string): Promise<boolean> {
	const quiet = ["--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", commit, "--"];
	for (const what of [["diff", "--cached"], ["diff"]])
		if ((await gitCode([...what, ...quiet], { in: folder, ok: [1] })).code !== 0) return false;
	return true;
}

const author = (name: string) => ({
	GIT_AUTHOR_NAME: `${name} (Roundhouse)`,
	GIT_AUTHOR_EMAIL: "roundhouse@localhost",
	GIT_COMMITTER_NAME: `${name} (Roundhouse)`,
	GIT_COMMITTER_EMAIL: "roundhouse@localhost",
});

/** Opens the worktree of a branch, making branch and folder when they aren't there. */
export async function openTree(
	project: { path: string },
	path: string,
	at: { branch: string; from: string } | { detached: string },
): Promise<Tree> {
	const common = await commonDir(project.path);
	const there = treeAt(common, path);
	if (there) {
		// Left by a git that was killed. Nothing of ours is running in here now.
		rmSync(join(there.gitDir, "index.lock"), { force: true });
		return there;
	}
	await removeFolder(path);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	await git(["worktree", "prune"], { in: project.path });
	if ("detached" in at)
		await git(["worktree", "add", "--quiet", "--detach", path, at.detached], { in: project.path });
	else if (await branchSha(project.path, at.branch)) {
		await git(["worktree", "add", "--quiet", path, at.branch], { in: project.path });
	} else {
		await git(["worktree", "add", "--quiet", "--no-track", "-b", at.branch, path, at.from], {
			in: project.path,
		});
	}
	return treeAt(common, path)!;
}

export async function closeTree(project: { path: string }, path: string) {
	if (existsSync(project.path)) {
		await gitCode(["worktree", "remove", "--force", "--force", path], { in: project.path, ok: [1, 128] });
	}
	await removeFolder(path);
	if (existsSync(project.path)) await gitCode(["worktree", "prune"], { in: project.path, ok: [1, 128] });
}

/** Exactly `commit`, with nothing left from before. */
export async function resetTree(tree: Tree, commit: string) {
	rmSync(join(tree.gitDir, "index.lock"), { force: true });
	await git(["reset", "--hard", "--quiet"], { in: tree });
	await git(["checkout", "--quiet", "--detach", "--force", commit], { in: tree });
	// Twice -f: also folders that are repositories themselves.
	await git(["clean", "-ffdxq"], { in: tree });
	// It leaves a submodule's folder as it is, with what the last checks may have put there.
	for (const path of await submodules(tree)) {
		const full = join(tree.path, path);
		const real = existsSync(dirname(full)) && realpathSync(dirname(full));
		if (!real || !`${real}${sep}`.startsWith(`${realpathSync(tree.path)}${sep}`)) continue;
		rmSync(full, { recursive: true, force: true });
		mkdirSync(full);
	}
}

/**
 * Puts a worktree back on its branch, with the files as they are. An agent may have switched to a branch of its own
 * and committed there, or our branch is gone: then it is made again where it was, or at `from` when nobody knows.
 */
export async function ownBranch(tree: Tree, branch: string, from: string) {
	const ref = `refs/heads/${branch}`;
	const on = (await gitCode(["symbolic-ref", "--quiet", "HEAD"], { in: tree, ok: [1, 128] })).out;
	const at = await sha(tree, ref);
	if (on === ref && at) return;
	const head = await sha(tree, "HEAD");
	if (!at) await git(["update-ref", ref, head ?? (await lastHead(tree)) ?? from], { in: tree });
	else if (head && head !== at) {
		if (await contains(tree, head, at)) await git(["update-ref", ref, head, at], { in: tree });
		// It went back to something older, such as main. The work is on the branch, and what it changed since comes along.
		else if (
			(await contains(tree, at, head)) &&
			(await gitCode(["checkout", "--quiet", branch, "--"], { in: tree, ok: [1, 128] })).code === 0
		)
			return;
	}
	await git(["symbolic-ref", "HEAD", ref], { in: tree });
}
/** Where HEAD was last, from its own log. git can't say when the branch it names is gone. */
async function lastHead(tree: Tree): Promise<string | null> {
	const log = join(tree.gitDir, "logs", "HEAD");
	const last = existsSync(log) && readFileSync(log, "utf8").trim().split("\n").at(-1)!.split(" ")[1];
	return last && /^[0-9a-f]{40,64}$/.test(last) ? await sha(tree, last) : null;
}

const marker = "roundhouse-setup";
/** The setup command this worktree has been through. In the repository's own folder, where agents don't write. */
export const setUpWith = (tree: Tree) => {
	const file = join(tree.gitDir, marker);
	return existsSync(file) ? readFileSync(file, "utf8") : "";
};
export const markSetUp = (tree: Tree, command: string) => writeFileSync(join(tree.gitDir, marker), command);

export const merging = (tree: Tree) => existsSync(join(tree.gitDir, "MERGE_HEAD"));

/** Files that still have conflict markers in them, of those that git couldn't merge. */
export async function conflicts(tree: Tree): Promise<string[]> {
	const list = await git(["diff", "--name-only", "--diff-filter=U", "--ignore-submodules=all", "-z"], {
		in: tree,
	});
	return list
		.split("\0")
		.filter(Boolean)
		.filter((path) => {
			try {
				return /^(<{7}|>{7}) /m.test(readFileSync(join(tree.path, path), "utf8"));
			} catch {
				return false; // Deleted, which settles it.
			}
		});
}

/** Commits everything in the worktree, if there is anything. Gives false while conflicts are left. */
export async function commitAll(tree: Tree, message: string, agent: string): Promise<boolean> {
	if ((await conflicts(tree)).length) return false;
	await addAll(tree);
	// A repository inside this one would become a link to a commit nobody else has.
	const links = (
		await git(["diff", "--cached", "--raw", "--no-renames", "--ignore-submodules=none", "-z", "HEAD"], {
			in: tree,
		})
	).split("\0");
	for (let index = 0; index + 1 < links.length; index += 2) {
		if (links[index]!.startsWith(":000000 160000")) {
			await git(["update-index", "--force-remove", "--", links[index + 1]!], { in: tree });
		}
	}
	const changed = (await gitCode(["diff", "--cached", "--quiet", "HEAD"], { in: tree, ok: [1] })).code === 1;
	if (changed || merging(tree)) {
		await git(["commit", "--quiet", "--no-verify", "--allow-empty", "--cleanup=verbatim", "-m", message], {
			in: tree,
			env: author(agent),
		});
	}
	return true;
}

/** Merges `commit` in. Gives the files in conflict, left in the worktree with markers; empty when it worked. */
export async function mergeIn(tree: Tree, commit: string, message: string, agent: string): Promise<string[]> {
	const { code, out } = await gitCode(["merge", "--no-ff", "--no-verify", "--quiet", "-m", message, commit], {
		in: tree,
		ok: [1],
		env: { ...author(agent), ...(await leaveSubmodules(tree)) },
	});
	if (code === 0) return [];
	const files = (
		await git(["diff", "--name-only", "--diff-filter=U", "--ignore-submodules=all", "-z"], { in: tree })
	)
		.split("\0")
		.filter(Boolean);
	if (!files.length) throw new Error(`git could not merge: ${out.slice(0, 500)}`);
	return files;
}

export const headOf = async (tree: Tree) => (await sha(tree, "HEAD"))!;
