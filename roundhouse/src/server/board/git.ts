// Git, run so that nothing in a repository or a worktree makes it run a program of theirs.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export class GitError extends Error {
	readonly code: number | null;
	constructor(args: string[], code: number | null, text: string) {
		super(`git ${args.find((arg) => !arg.startsWith("-")) ?? ""}: ${text.trim() || `exit ${code}`}`);
		this.code = code;
	}
}

export type At = {
	/** The folder, or a worktree's `Tree`. */
	in: string | Tree;
	/** Exit codes that are an answer, not a failure. */
	ok?: number[];
	env?: Record<string, string>;
	signal?: AbortSignal;
};
/** One of our worktrees. An agent can change its `.git` file, so git is told where the real one is. */
export type Tree = { path: string; gitDir: string };

const always = [
	"-c",
	"core.hooksPath=/dev/null",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"commit.gpgSign=false",
].concat(
	["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "submodule.recurse=false"],
	["-c", "diff.ignoreSubmodules=all", "-c", "core.quotePath=false", "-c", "advice.detachedHead=false"],
	["-c", "merge.conflictStyle=merge", "-c", "rerere.enabled=false", "-c", "log.showSignature=false"],
);

/**
 * For status: only files git knows, and no look into submodules. Git runs itself in those, with the settings it finds
 * there, and an agent can write a repository into such a folder. `.gitmodules` can overrule the setting above,
 * but not the option.
 */
export const tracked = ["--porcelain", "--untracked-files=no", "--ignore-submodules=all"];

/** Runs git and gives what it printed, without the last newline. Throws GitError. */
export async function git(args: string[], at: At): Promise<string> {
	return (await gitCode(args, at)).out;
}

export function gitCode(args: string[], at: At): Promise<{ code: number; out: string }> {
	const tree = typeof at.in === "string" ? null : at.in;
	const where = tree ? [`--git-dir=${tree.gitDir}`, `--work-tree=${tree.path}`] : [];
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
	return new Promise((resolve, reject) => {
		const child = spawn("git", [...always, ...where, ...args], {
			cwd: tree ? tree.path : (at.in as string),
			env: {
				...env,
				LC_ALL: "C",
				GIT_TERMINAL_PROMPT: "0",
				GIT_OPTIONAL_LOCKS: "0",
				GIT_EDITOR: "true",
				...at.env,
			},
			stdio: ["ignore", "pipe", "pipe"],
			signal: at.signal,
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on("data", (chunk) => out.push(chunk));
		child.stderr.on("data", (chunk) => err.push(chunk));
		child.on("error", (error) =>
			reject(
				new GitError(
					args,
					null,
					"code" in error && error.code === "ENOENT" ? "The folder or git itself is missing." : error.message,
				),
			),
		);
		child.on("close", (code) => {
			const text = Buffer.concat(out).toString("utf8").replace(/\n$/, "");
			if (code === 0 || (code !== null && at.ok?.includes(code))) return resolve({ code, out: text });
			reject(new GitError(args, code, Buffer.concat(err).toString("utf8") || text));
		});
	});
}

/** Where the index has a submodule. */
export async function submodules(tree: Tree, env?: Record<string, string>): Promise<string[]> {
	const links = (await git(["ls-files", "--stage", "-z"], { in: tree, env }))
		.split("\0")
		.filter((entry) => entry.startsWith("160000 "))
		.map((entry) => entry.slice(entry.indexOf("\t") + 1));
	return [...new Set(links)];
}

/**
 * For commands without an option about submodules, such as merge, which starts others: says for each name in
 * `.gitmodules` that it is to be left alone. A setting from the command line comes before that file.
 */
export async function leaveSubmodules(tree: Tree): Promise<Record<string, string>> {
	const file = join(tree.path, ".gitmodules");
	if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return {};
	const { out } = await gitCode(
		["config", "--file", file, "-z", "--name-only", "--get-regexp", "^submodule\\."],
		{
			in: tree,
			ok: [1],
		},
	);
	// Only the last dot ends the name: it may have dots in it.
	const names = new Set(
		out
			.split("\0")
			.filter(Boolean)
			.map((key) => key.slice(0, key.lastIndexOf("."))),
	);
	const env: Record<string, string> = { GIT_CONFIG_COUNT: String(names.size) };
	for (const [index, name] of [...names].entries()) {
		env[`GIT_CONFIG_KEY_${index}`] = `${name}.ignore`;
		env[`GIT_CONFIG_VALUE_${index}`] = "all";
	}
	return env;
}

/**
 * Everything in the worktree, into the index. Not the submodules: `git add` has no option to stay out of them, and
 * it would run git with the settings inside, outside any sandbox. A submodule that isn't a folder any more goes.
 */
export async function addAll(tree: Tree, env?: Record<string, string>) {
	const still: string[] = [];
	for (const path of await submodules(tree, env)) {
		if (lstatSync(join(tree.path, path), { throwIfNoEntry: false })?.isDirectory()) still.push(path);
		else await git(["update-index", "--force-remove", "--", path], { in: tree, env });
	}
	const out = still.map((path) => `:(exclude,top,literal)${path}`);
	await git(["add", "--all", "--", ".", ...out], { in: tree, env });
}

export const commonDir = (folder: string) =>
	git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { in: folder });

/** Null when there is no such commit. */
export async function sha(folder: string | Tree, name: string): Promise<string | null> {
	const { code, out } = await gitCode(
		["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`],
		{
			in: folder,
			ok: [1, 128],
		},
	);
	return code === 0 ? out : null;
}
export const branchSha = (folder: string, branch: string) => sha(folder, `refs/heads/${branch}`);

/** Whether everything in `older` is in `newer`. */
export async function contains(folder: string | Tree, newer: string, older: string): Promise<boolean> {
	return (await gitCode(["merge-base", "--is-ancestor", older, newer], { in: folder, ok: [1] })).code === 0;
}

/** Looks a worktree up in the repository's own list, not in the worktree. Null when it isn't one. */
export function treeAt(common: string, path: string): Tree | null {
	const list = join(common, "worktrees");
	if (!existsSync(list) || !existsSync(path)) return null;
	const real = realpathSync(path);
	for (const name of readdirSync(list)) {
		const file = join(list, name, "gitdir");
		if (!existsSync(file)) continue;
		const folder = dirname(readFileSync(file, "utf8").trim());
		if (folder === path || folder === real) return { path: real, gitDir: join(list, name) };
	}
	return null;
}

/** Folders that have `branch` checked out, or are in the middle of a rebase or bisect of it. */
export async function checkouts(folder: string, branch: string): Promise<{ path: string; busy: boolean }[]> {
	const found: { path: string; busy: boolean }[] = [];
	const common = await commonDir(folder);
	const list = await git(["worktree", "list", "--porcelain", "-z"], { in: folder });
	for (const entry of list.split("\0\0")) {
		const lines = entry.split("\0");
		const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
		if (!path || lines.includes("bare")) continue;
		if (lines.includes(`branch refs/heads/${branch}`)) {
			found.push({ path, busy: false });
			continue;
		}
		const gitDir = treeAt(common, path)?.gitDir ?? common;
		const busy = ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"].some((name) => {
			const file = join(gitDir, name);
			return existsSync(file) && readFileSync(file, "utf8").trim().replace("refs/heads/", "") === branch;
		});
		if (busy) found.push({ path, busy: true });
	}
	return found;
}
