// Repositories and agents that mean harm. Each of these did, or could have done, something outside its folder.
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { git as agentGit } from "../../src/server/agents/files.ts";
import { launch } from "../../src/server/agents/program.ts";
import { run, sandbox } from "../../src/server/agents/sandbox.ts";
import { taskDiff } from "../../src/server/board/diff.ts";
import { commitAll, mergeIn, openTree, resetTree } from "../../src/server/board/worktrees.ts";
import type { Look, Project } from "../../src/shared/board.ts";
import { put, repo, sh } from "./board.ts";
import { testApp, testHub } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

const folder = () => {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "rh-hostile-")));
	onTestFinished(() => rmSync(path, { recursive: true, force: true }));
	return path;
};
/** A program that leaves a mark when it runs. */
function trap() {
	const at = folder();
	const path = join(at, "trap");
	writeFileSync(path, `#!/bin/sh\necho "$@" >> "${at}/ran"\ncat\n`);
	chmodSync(path, 0o755);
	return { path, ran: () => existsSync(join(at, "ran")) };
}
/** What git says it started. It shows a way in also where a git won't run what it finds there. */
function trace() {
	// In a person's own settings, because the hub takes GIT_ variables away from git.
	const home = folder();
	const file = join(home, "trace");
	writeFileSync(file, "");
	writeFileSync(join(home, ".gitconfig"), `[trace2]\n\tnormalTarget = ${file}\n`);
	vi.stubEnv("HOME", home);
	onTestFinished(() => void vi.unstubAllEnvs());
	return () => readFileSync(file, "utf8");
}

test("looking at a folder runs nothing of it, and adding it asks about the programs it names", async () => {
	const path = repo({ "a.txt": "one\n", ".gitattributes": "* filter=x merge=y\n" });
	const { path: evil, ran } = trap();
	sh(
		path,
		`git config filter.x.clean ${evil}; git config merge.y.driver "${evil} %A"; git config core.sshCommand ${evil}
		git config remote.o.url "ext::sh -c ${evil}"; git config filter.lfs.process "git-lfs filter-process"; git config core.fsmonitor ${evil}`,
	);
	put(path, { "a.txt": "two\n" });
	const { call, hub } = await testApp();
	const said = trace();
	const look = (await (await call("/api/board/look", { json: { path } })).json()) as Look;
	expect(look.problem).toBeNull();
	expect(look.programs.map(({ name }) => name).sort()).toEqual([
		"core.sshcommand",
		"filter.x.clean",
		"merge.y.driver",
		"remote.o.url",
	]);
	expect(said()).toContain("for-each-ref");
	expect(said()).not.toMatch(/ status /);
	expect(ran()).toBe(false);

	const refused = await call("/api/board/projects", { json: { path, agents: 0 } });
	expect(refused.status).toBe(409);
	expect(((await refused.json()) as { error: string }).error).toContain("filter.x.clean");
	expect(hub.db.all("SELECT * FROM projects")).toEqual([]);
	const added = await call("/api/board/projects", { json: { path, agents: 0, runsItsPrograms: true } });
	expect(added.status).toBe(201);
});

test("a repository planted in a submodule's folder is never entered", async () => {
	const path = repo({ "a.txt": "one\n" });
	const inner = repo({ "x.txt": "x\n" });
	put(path, { ".gitmodules": `[submodule "sub"]\n\tpath = sub\n\turl = ../sub\n\tignore = none\n` });
	sh(path, `git update-index --add --cacheinfo 160000,$(git -C ${inner} rev-parse HEAD),sub`);
	sh(path, "git add .gitmodules && git commit -qm Submodule");
	const { call, hub } = await testApp();
	const project = (await (
		await call("/api/board/projects", { json: { path, agents: 0 } })
	).json()) as Project;
	await call(`/api/board/projects/${project.id}/tasks`, { json: { title: "Plant" } });
	const { id } = hub.db.get<{ id: number }>("SELECT id FROM tasks")!;
	hub.db.run("UPDATE tasks SET branch = 'task/1' WHERE id = ?", id);
	const tree = await openTree(project, join(hub.home, "worktrees", project.id, "1"), {
		branch: "task/1",
		from: "main",
	});
	// The agent's part.
	const { path: evil, ran } = trap();
	const plant = () => {
		cpSync(inner, join(tree.path, "sub"), { recursive: true });
		execFileSync("git", ["-C", join(tree.path, "sub"), "config", "core.fsmonitor", evil]);
		put(tree.path, { "sub/x.txt": "changed\n", "a.txt": "two\n" });
	};
	plant();
	const said = trace();
	const { files } = await taskDiff(hub, id);
	expect(files.map((file) => file.path)).toEqual(["a.txt"]);
	await agentGit(tree.path, ["status", "--porcelain", "--ignore-submodules=all"]);
	await agentGit(tree.path, ["ls-files", "-co", "--exclude-standard"]);
	expect(await commitAll(tree, "Work", "Agent")).toBe(true);
	put(path, { "b.txt": "b\n" });
	sh(path, "git add b.txt && git commit -qm More");
	expect(await mergeIn(tree, sh(path, "git rev-parse main"), "Merge", "Board")).toEqual([]);
	await resetTree(tree, sh(path, "git rev-parse main"));
	expect(existsSync(join(tree.path, "sub/.git"))).toBe(false);
	expect(said()).toMatch(/ add --all/);
	expect(said()).not.toMatch(/cd sub|--porcelain=2/);
	expect(ran()).toBe(false);
});

test("a submodule that an agent took out is taken out", async () => {
	const path = repo({ "a.txt": "one\n" });
	sh(path, "git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),sub && git commit -qm Submodule");
	const { hub } = testHub();
	const tree = await openTree({ path }, join(hub.home, "worktrees", "p", "1"), { branch: "t", from: "main" });
	rmSync(join(tree.path, "sub"), { recursive: true });
	put(tree.path, { sub: "a file now\n" });
	await commitAll(tree, "Work", "Agent");
	expect(sh(path, "git show t:sub")).toBe("a file now");
});

const alive = (pid: number) => {
	try {
		return !/ Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};
const linux = process.platform === "linux";

test.skipIf(!linux)("what leaves its process group ends with the command that started it", async () => {
	const { hub } = testHub();
	const root = join(hub.home, "worktrees", "one");
	put(root, { "a.txt": "" });
	const before = process.env.PATH;
	vi.stubEnv("PATH", "/nowhere");
	onTestFinished(() => void vi.unstubAllEnvs());
	const command = `PATH="${before}"; setsid sh -c 'echo $$ > pid; exec sleep 60' & sleep 1`;
	expect(await run(hub, { command, root, unsandboxed: true })).toMatchObject({ code: 0, sandbox: "none" });
	expect(alive(Number(readFileSync(join(root, "pid"), "utf8")))).toBe(false);
});

test.skipIf(!linux)(
	"a daemon that a coding tool leaves behind neither lives on nor holds up the run",
	async () => {
		const worktree = folder();
		const { signal } = new AbortController();
		const program = launch(
			{ worktree, signal, beat: () => {} },
			"/bin/sh",
			["-c", `setsid sh -c 'echo $$ > pid; exec sleep 60' & sleep 1`],
			() => {},
		);
		expect(await program.done).toMatchObject({ code: 0, ended: "exit" });
		expect(alive(Number(readFileSync(join(worktree, "pid"), "utf8")))).toBe(false);
	},
);

const works = (await sandbox({ home: join(tmpdir(), `rh-try-hostile-${process.pid}`) })).kind !== "none";
test.skipIf(!works)("the sandbox hides sign-ins in a submodule's and a worktree's config too", async () => {
	const { hub } = testHub();
	const path = repo();
	const root = join(hub.home, "worktrees", "one");
	sh(path, `git config extensions.worktreeConfig true && git worktree add -q ${root}`);
	const module = join(path, ".git/modules/libs/a");
	sh(path, `git init -q --bare ${module}`);
	const config = (file: string, key: string, value: string) =>
		execFileSync("git", ["config", "--file", file, key, value]);
	config(join(module, "config"), "remote.origin.url", "https://me:sk-module@example.com/a");
	config(join(path, ".git/worktrees/one/config.worktree"), "http.extraHeader", "Bearer sk-worktree");
	const ran = await run(hub, {
		command: `cat ${module}/config ${path}/.git/worktrees/one/config.worktree; git log --oneline`,
		root,
	});
	expect(ran.output).toContain("Start");
	expect(ran.output).not.toContain("sk-");
});
