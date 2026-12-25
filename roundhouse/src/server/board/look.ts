// What is in a folder: whether it can be a project, and which commands would check it.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Look } from "../../shared/board.ts";
import type { Hub } from "../hub.ts";
import { branchSha, GitError, git, gitCode, tracked } from "./git.ts";
import { programsIn } from "./programs.ts";
import { Refused } from "./store.ts";
import { besideName } from "./worktrees.ts";

const spelled = (path: string) =>
	path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
const text = (...path: string[]) => {
	try {
		return readFileSync(join(...path), "utf8");
	} catch {
		return null;
	}
};
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Folders that start with what was typed, for the page to suggest. */
export function folders(typed: string): { path: string; repository: boolean }[] {
	const path = spelled(typed.trim() || "~/");
	if (!isAbsolute(path)) return [];
	const [parent, start] = path.endsWith(sep) ? [path, ""] : [dirname(path), basename(path)];
	let names: string[];
	try {
		names = readdirSync(parent, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
			.map((entry) => entry.name);
	} catch {
		return [];
	}
	return names
		.filter((name) => name.toLowerCase().startsWith(start.toLowerCase()))
		.filter((name) => start.startsWith(".") || !name.startsWith("."))
		.sort((a, b) => a.localeCompare(b))
		.map((name) => join(parent, name))
		.filter(isFolder)
		.slice(0, 30)
		.map((path) => ({ path, repository: existsSync(join(path, ".git")) }));
}

export async function look(hub: Hub, typed: string): Promise<Look> {
	const asked = resolve(spelled(typed.trim()));
	const found: Look = {
		path: asked,
		name: basename(asked),
		exists: existsSync(asked),
		repository: false,
		target: "main",
		branches: [],
		checks: "",
		setup: "",
		from: null,
		clean: true,
		programs: [],
		problem: null,
	};
	const no = (problem: string) => ({ ...found, problem });
	if (!isAbsolute(spelled(typed.trim()))) return no("Type the whole path, starting with / or ~.");
	const home = existsSync(hub.home) ? realpathSync(hub.home) : resolve(hub.home);
	if (`${asked}${sep}`.startsWith(`${home}${sep}`)) return no("This is Roundhouse's own folder.");
	if (!found.exists) return found;
	if (!isFolder(asked)) return no("This is a file, not a folder.");

	let path: string;
	try {
		const inside = await gitCode(["rev-parse", "--show-toplevel"], { in: asked, ok: [128] });
		if (inside.code !== 0) {
			// Not a repository, or one that git won't touch, and then it says why.
			if (existsSync(join(asked, ".git"))) await git(["rev-parse", "--show-toplevel"], { in: asked });
			if (readdirSync(asked).length === 0) return found;
			return no(
				"This folder isn't a git repository. Run `git init` in it, commit your files, and try again.",
			);
		}
		path = inside.out;
	} catch (error) {
		return no(error instanceof GitError ? error.message.slice(0, 500) : "Git can't read this folder.");
	}
	found.path = path;
	found.name = basename(path);
	found.repository = true;
	found.branches = (
		await git(["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)", "refs/heads"], {
			in: path,
		})
	)
		.split("\n")
		.filter((name) => name && !name.startsWith("roundhouse/"));
	if (!found.branches.length)
		return no("This repository has no commits yet. Make a first one, and try again.");
	const current = (await gitCode(["symbolic-ref", "--quiet", "--short", "HEAD"], { in: path, ok: [1] })).out;
	found.target =
		["main", "master", "trunk", current].find((name) => found.branches.includes(name)) ?? found.branches[0]!;
	found.programs = await programsIn(path);
	// Comparing files runs a repository's filters. Looking at a folder must not run anything of it.
	if (!found.programs.length) found.clean = (await git(["status", ...tracked], { in: path })) === "";
	Object.assign(found, suggest(path));
	if (hub.db.get("SELECT 1 FROM projects WHERE path = ?", path))
		found.problem = "This folder is on the board already.";
	return found;
}

/** Commands from what is in the folder. Only suggested: a person confirms them before anything runs. */
export function suggest(path: string): Pick<Look, "checks" | "setup" | "from"> {
	const has = (name: string) => existsSync(join(path, name));
	const manifest = text(path, "package.json");
	if (manifest !== null) {
		try {
			const {
				scripts = {},
				packageManager = "",
				...more
			} = JSON.parse(manifest) as {
				scripts?: Record<string, string>;
				packageManager?: string;
			} & Record<string, unknown>;
			const installs = ["dependencies", "devDependencies", "optionalDependencies", "workspaces"].some(
				(name) => Object.keys(more[name] ?? {}).length > 0,
			);
			const named = /^(pnpm|yarn|bun|npm)@(\d+)/.exec(packageManager);
			const uses =
				named?.[1] ??
				(has("pnpm-lock.yaml")
					? "pnpm"
					: has("yarn.lock")
						? "yarn"
						: has("bun.lock") || has("bun.lockb")
							? "bun"
							: "npm");
			// Without a lock file, installing would write one, and it would land with the agent's work.
			const locked = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"].some(has);
			const setup = {
				pnpm: has("pnpm-lock.yaml")
					? "pnpm install --frozen-lockfile --prefer-offline"
					: "pnpm install --no-lockfile",
				yarn:
					Number(named?.[2] ?? 1) > 1 || has(".yarnrc.yml")
						? "yarn install --immutable"
						: "yarn install --frozen-lockfile",
				bun: "bun install --frozen-lockfile",
				npm: has("package-lock.json") ? "npm ci" : "npm install --no-package-lock",
			}[uses]!;
			const useful = Object.keys(scripts).filter((name) => !scripts[name]!.includes("no test specified"));
			const wanted = useful.includes("check") ? ["check"] : ["lint", "typecheck", "test", "build"];
			const checks = wanted.filter((name) => useful.includes(name)).map((name) => `${uses} run ${name}`);
			return {
				setup: installs || locked || has("pnpm-workspace.yaml") ? setup : "",
				checks: checks.join(" && "),
				from: "package.json",
			};
		} catch {
			// Not JSON. Maybe something else here says how to check it.
		}
	}
	if (has("Cargo.toml")) return { setup: "", checks: "cargo test", from: "Cargo.toml" };
	if (has("go.mod")) return { setup: "", checks: "go vet ./... && go test ./...", from: "go.mod" };
	const python = text(path, "pyproject.toml");
	if (python !== null) {
		const uv = has("uv.lock") || python.includes("[tool.uv");
		const run = uv ? "uv run " : "";
		const checks = [
			python.includes("[tool.ruff") && `${run}ruff check .`,
			(python.includes("pytest") || has("tests")) && `${run}pytest`,
		];
		return {
			setup: uv ? "uv sync" : "",
			checks: checks.filter(Boolean).join(" && "),
			from: "pyproject.toml",
		};
	}
	for (const file of ["Makefile", "makefile", "GNUmakefile"]) {
		const goal = /^(check|test)\s*:(?!=)/m.exec(text(path, file) ?? "")?.[1];
		if (goal)
			return {
				setup: "",
				checks: `make ${/^check\s*:(?!=)/m.test(text(path, file)!) ? "check" : goal}`,
				from: file,
			};
	}
	return { setup: "", checks: "", from: null };
}

/** Makes a new, empty repository with one commit, so that there is a branch to work from. */
export async function create(path: string) {
	const full = resolve(spelled(path.trim()));
	if (existsSync(full) && (!isFolder(full) || readdirSync(full).length)) {
		throw new Refused("There is something in this folder already.", 400);
	}
	mkdirSync(full, { recursive: true });
	await git(["init", "--quiet", "--initial-branch=main"], { in: full });
	await git(["commit", "--quiet", "--allow-empty", "-m", "Start"], {
		in: full,
		env: {
			GIT_AUTHOR_NAME: "Roundhouse",
			GIT_AUTHOR_EMAIL: "roundhouse@localhost",
			GIT_COMMITTER_NAME: "Roundhouse",
			GIT_COMMITTER_EMAIL: "roundhouse@localhost",
		},
	});
}

export async function checkTarget(path: string, target: string) {
	if (target.startsWith("-") || !(await branchSha(path, target))) {
		throw new Refused(`There is no branch ${target} in ${path}.`, 400);
	}
	if (target.startsWith(besideName("")))
		throw new Refused("Roundhouse keeps finished work there. Pick another.", 400);
}
