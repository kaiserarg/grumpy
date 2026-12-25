import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { answer, approve, type Waiting, waiting } from "../../src/server/agents/approve.ts";
import { type Command, NoSandbox, run, sandbox } from "../../src/server/agents/sandbox.ts";
import { testApp, testHub } from "./helpers.ts";

const works = (await sandbox({ home: join(tmpdir(), `rh-try-${process.pid}`) })).kind !== "none";

/** A repository with a worktree under the hub's folder, which is where the board puts them. */
function setUp() {
	const { hub } = testHub();
	const repo = join(hub.home, "repo");
	const root = join(hub.home, "worktrees", "one");
	const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
	mkdirSync(repo);
	git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "a.txt"), "hello\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
	git("worktree", "add", "-q", root);
	return { hub, repo, root, git };
}
/** Takes every sandbox away by leaving no program to find. bash is started by its full path. */
function withoutSandbox() {
	const before = process.env.PATH;
	process.env.PATH = "/nowhere";
	onTestFinished(() => {
		process.env.PATH = before;
	});
}

describe.skipIf(!works)("in the sandbox", () => {
	test("nothing outlives a hub that is killed while commands start", async () => {
		const { hub, root } = setUp();
		const mark = `62.${process.pid}`;
		const code = `
			const { run } = await import(${JSON.stringify(join(import.meta.dirname, "../../src/server/agents/sandbox.ts"))});
			const hub = { home: ${JSON.stringify(hub.home)}, closing: new AbortController().signal };
			const one = (command) => run(hub, { command, root: ${JSON.stringify(root)} });
			await one("true");
			console.log("ready");
			for (;;) await Promise.all([1, 2, 3, 4].map(() => one("sleep ${mark} & sleep 0.01")));`;
		const left = () =>
			readdirSync("/proc").filter((name) => {
				try {
					return readFileSync(`/proc/${name}/cmdline`, "latin1").startsWith(`sleep\0${mark}`);
				} catch {
					return false;
				}
			});
		for (let turn = 0; turn < 12; turn++) {
			const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
				stdio: ["ignore", "pipe", "ignore"],
			});
			await once(child.stdout, "data");
			await wait(turn * 9);
			child.kill("SIGKILL");
			await once(child, "exit");
			await vi.waitFor(() => expect(left()).toEqual([]), { timeout: 5000, interval: 100 });
		}
	}, 60_000);

	const inside = async (command: string, more: Partial<Command> = {}) => {
		const at = setUp();
		return { ...at, ran: await run(at.hub, { command, root: at.root, ...more }) };
	};

	test("writes in the worktree and nowhere else", async () => {
		const { ran, root, hub, repo } = await inside(
			`echo x > new.txt; echo x > ../../repo/a.txt; echo x > /etc/rh-test; echo x > ../../stolen; echo end`,
		);
		expect(ran).toMatchObject({ code: 0, ended: "exit" });
		expect(readFileSync(join(root, "new.txt"), "utf8")).toBe("x\n");
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("hello\n");
		expect(existsSync("/etc/rh-test")).toBe(false);
		expect(existsSync(join(hub.home, "stolen"))).toBe(false);
	});

	test("can't see the home folder, the hub's folder or its environment", async () => {
		const before = process.env.HOME;
		onTestFinished(() => {
			process.env.HOME = before;
			delete process.env.SECRET_KEY_FOR_TEST;
		});
		process.env.SECRET_KEY_FOR_TEST = "sk-visible";
		const { hub, root } = setUp();
		const home = join(hub.home, "person");
		mkdirSync(join(home, ".ssh"), { recursive: true });
		mkdirSync(join(home, ".cargo/bin"), { recursive: true });
		writeFileSync(join(home, ".ssh/id"), "sk-ssh");
		writeFileSync(join(home, ".cargo/credentials.toml"), "sk-cargo");
		writeFileSync(join(home, ".cargo/bin/tool"), "a tool");
		writeFileSync(join(hub.home, "master.key"), "sk-master");
		process.env.HOME = home;
		const ran = await run(hub, {
			command: `cat ../../master.key ~/.ssh/id ~/.cargo/credentials.toml ~/.cargo/bin/tool; env; cat /proc/[0-9]*/environ`,
			root,
		});
		expect(ran.output).not.toContain("sk-");
		expect(ran.output).toContain("a tool");
		expect(ran.output).toContain("PATH=");
	});

	test("git works for reading, and .git can't be changed or swapped", async () => {
		const { ran, root } = await inside(
			`git log --oneline | cat; git status --short; rm -f .git; mv .git old; echo "gitdir: /tmp/evil" > .git; git config core.fsmonitor evil; echo end`,
		);
		expect(ran.output).toMatch(/^\w{7} one$/m);
		expect(readFileSync(join(root, ".git"), "utf8")).toContain("/repo/.git/worktrees/one");
		expect(existsSync(join(root, "old"))).toBe(false);
	});

	test("a password in the repository's git config stays outside", async () => {
		const { hub, root, git } = setUp();
		git("remote", "add", "origin", "https://me:hunter2@example.com/x.git");
		const ran = await run(hub, { command: "git config --list; git log --oneline", root });
		expect(ran.output).not.toContain("hunter2");
		expect(ran.output).toContain(" one");
	});

	test("no network unless allowed", async () => {
		const server = createServer((socket) => socket.end("hi")).listen(0, "127.0.0.1");
		onTestFinished(() => void server.close());
		await new Promise((done) => server.once("listening", done));
		const { port } = server.address() as { port: number };
		const command = `cat < /dev/tcp/127.0.0.1/${port}`;
		expect((await inside(command)).ran.output).not.toMatch(/^hi/);
		expect((await inside(command, { network: true })).ran.output).toBe("hi");
	});

	test("keeps a cache between commands", async () => {
		const { hub, root } = setUp();
		const cache = join(hub.home, "cache", "p1");
		await run(hub, { command: `echo kept > "$XDG_CACHE_HOME/x"`, root, cache });
		expect((await run(hub, { command: `cat "$XDG_CACHE_HOME/x"`, root, cache })).output).toBe("kept\n");
	});
});

describe.each(works ? ["sandbox", "none"] : ["none"])("ending commands (%s)", (kind) => {
	const at = () => {
		if (kind === "none") withoutSandbox();
		return { ...setUpOnce(), unsandboxed: true };
	};
	const setUpOnce = () => {
		const { hub } = testHub();
		const root = join(hub.home, "w");
		mkdirSync(root);
		return { hub, root };
	};

	test("at the time limit, with everything it started", async () => {
		const { hub, ...rest } = at();
		const command = `echo began; (while :; do echo x >> ticks; /bin/sleep 0.05; done) & /bin/sleep 30`;
		const ran = await run(hub, { ...rest, command, timeoutMs: 400 });
		expect(ran).toMatchObject({ code: null, ended: "timeout" });
		expect(ran.output).toContain("began");
		const size = readFileSync(join(rest.root, "ticks"), "utf8").length;
		await wait(300);
		expect(readFileSync(join(rest.root, "ticks"), "utf8").length).toBe(size);
	});

	test("one that ignores the polite signal", async () => {
		const { hub, ...rest } = at();
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 200);
		const command = `trap '' TERM; while :; do /bin/sleep 0.1; done`;
		const ran = await run(hub, { ...rest, command, signal: stop.signal });
		expect(ran).toMatchObject({ code: null, ended: "stopped" });
		expect(ran.ms).toBeLessThan(4000);
	});

	test("something left in the background doesn't hold up the answer", async () => {
		const { hub, ...rest } = at();
		const ran = await run(hub, { ...rest, command: "/bin/sleep 20 & echo done; exit 3" });
		expect(ran).toMatchObject({ code: 3, output: "done\n" });
		expect(ran.ms).toBeLessThan(3000);
	});

	test("keeps the start and the end of a long output", async () => {
		const { hub, ...rest } = at();
		const command = "echo first; for i in {1..20000}; do echo line $i; done; echo last";
		const ran = await run(hub, { ...rest, command, keep: 1000 });
		expect(ran.output).toMatch(/^first\n[\s\S]*characters left out[\s\S]*last\n$/);
		expect(ran.output.length).toBeLessThan(1100);
		expect(ran.cut).toBeGreaterThan(100_000);
	});
});

test("without a sandbox it refuses, says why, and runs only what the caller vouches for", async () => {
	withoutSandbox();
	const { hub } = testHub();
	const root = join(hub.home, "w");
	mkdirSync(root);
	const { kind, why } = await sandbox(hub);
	expect(kind).toBe("none");
	if (process.platform === "linux") expect(why).toContain("install the package bubblewrap");
	await expect(run(hub, { command: "echo hi", root })).rejects.toThrow(NoSandbox);
	expect(await run(hub, { command: "echo hi", root, unsandboxed: true })).toMatchObject({
		output: "hi\n",
		sandbox: "none",
	});
});

test("refuses to work in a folder that holds the private ones", async () => {
	const { hub } = testHub();
	await expect(run(hub, { command: "true", root: "/", unsandboxed: true })).rejects.toThrow(
		"private folders",
	);
	await expect(run(hub, { command: "true", root: hub.home, cwd: "..", unsandboxed: true })).rejects.toThrow(
		"inside its worktree",
	);
});

describe("asking first", () => {
	type Hub = ReturnType<typeof testHub>["hub"];
	const addRun = (hub: Hub, run: string, project = "p") => {
		hub.db.run(
			"INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES (?, ?, ?, '')",
			project,
			project,
			project,
		);
		const { id } = hub.db.run(
			"INSERT INTO tasks (project, number, title, created_at, updated_at) VALUES (?, (SELECT count(*) FROM tasks), 't', '', '')",
			project,
		);
		hub.db.run(
			"INSERT INTO runs (id, task, agent, worker, started_at, beat_at) VALUES (?, ?, 'a', 'hub', '', '')",
			run,
			id,
		);
	};
	const never = new AbortController().signal;

	test("waits for the answer; always holds for that command in that project", async () => {
		const { hub, call } = await testApp();
		for (const [id, project] of [
			["r1", "p"],
			["r2", "p"],
			["r3", "q"],
		] as const)
			addRun(hub, id, project);
		const ask = (run: string, command: string) => approve(hub, { run, command, signal: never });
		const reply = (id: string, answer: string) =>
			call(`/api/approvals/${id}`, { method: "POST", json: { answer } });

		const first = ask("r1", "make");
		const { waiting: list } = (await (await call("/api/approvals")).json()) as { waiting: Waiting[] };
		expect(list).toMatchObject([{ run: "r1", command: "make", project: "p" }]);
		expect((await reply(list[0]!.id, "maybe")).status).toBe(400);
		expect((await reply(list[0]!.id, "always")).status).toBe(200);
		expect((await reply(list[0]!.id, "no")).status).toBe(409);
		expect(await first).toBe(true);
		expect(await ask("r2", "make")).toBe(true);

		const other = [ask("r3", "make"), ask("r2", "make clean")];
		expect(waiting(hub)).toHaveLength(2);
		for (const one of waiting(hub)) answer(hub, one.id, "no");
		expect(await Promise.all(other)).toEqual([false, false]);
	});

	test("yes holds once, and stopping the run is a no", async () => {
		const { hub } = testHub();
		addRun(hub, "r1");
		const first = approve(hub, { run: "r1", command: "make", signal: never });
		answer(hub, waiting(hub)[0]!.id, "yes");
		expect(await first).toBe(true);
		const stop = new AbortController();
		const second = approve(hub, { run: "r1", command: "make", signal: stop.signal });
		expect(waiting(hub)).toHaveLength(1);
		stop.abort();
		expect(await second).toBe(false);
		expect(waiting(hub)).toHaveLength(0);
	});
});
