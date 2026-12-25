import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import type { Socket } from "node:net";

/** What a git name stands for. */
export type Found = { oid: string; type: "blob" | "tree" | "commit" | "tag"; size: number };
export type Read = Found & { data: Buffer };
type RunOptions = { input?: string | Buffer; cwd?: string; env?: Record<string, string> };

/** Git said no. The message is git's own, without the password a remote's address may hold. */
export class GitError extends Error {
	readonly code: number | string;
	readonly stderr: string;
	/** A partial clone lacks an object, and the remote that has it can't be asked. */
	readonly isAway: boolean;
	constructor(args: string[], code: number | string, stderr: string) {
		const said = stderr.replace(/:\/\/[^/@\s]+@/g, "://").trim();
		const command = args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c") ?? "";
		super(said || `git ${command} failed (${code}).`);
		this.name = "GitError";
		this.code = code;
		this.stderr = said;
		// Git asks the remote through a second git. When that one gives up first, writing to it ends ours by SIGPIPE,
		// before it can say what was missing. We read all that git prints, so no other pipe of it breaks.
		this.isAway = code === "SIGPIPE" || /from promisor remote/.test(said);
	}
}

/**
 * Git sets these for its hooks. Someone who calls us from a hook, about the path they give, must not end up
 * in another repository or in the index of the commit that is being made.
 */
const LEFT_OUT = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_PREFIX",
	"GIT_NAMESPACE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

function environment(more?: Record<string, string>): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		LC_ALL: "C",
		// Nobody is there to answer a question.
		GIT_TERMINAL_PROMPT: "0",
		// Looking (git status) must not write the index.
		GIT_OPTIONAL_LOCKS: "0",
		// A path is a path, also when it has a star in it.
		GIT_LITERAL_PATHSPECS: "1",
	};
	for (const name of LEFT_OUT) delete env[name];
	return { ...env, ...more };
}

/**
 * We only read files and write our own ref, so none of the programs that a repository can name for git has a part
 * in it. An unpacked archive brings its .git/config along, and an agent may have written what we look at.
 */
const NO_PROGRAMS = ["core.fsmonitor=false", "core.hooksPath=/dev/null", "log.showSignature=false"].flatMap(
	(setting) => ["-c", setting],
);

/** Runs git with an argument array, never through a shell. */
function exec(args: string[], cwd: string, options: RunOptions = {}): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			"git",
			[...NO_PROGRAMS, ...args],
			{ cwd, env: environment(options.env), encoding: "buffer", maxBuffer: 1 << 30 },
			(error, stdout, stderr) => {
				if (!error) return resolve(stdout);
				const code = error.code ?? error.signal ?? "stopped";
				if (code === "ENOENT") {
					reject(new GitError(args, code, `Can't run git in ${cwd}: git or the folder is missing.`));
				} else reject(new GitError(args, code, stderr.toString()));
			},
		);
		// Git may stop before it has read everything. Its exit code says why.
		child.stdin?.on("error", () => {});
		child.stdin?.end(options.input);
	});
}

/** One repository, seen from one of its worktrees. */
export class Git {
	/** The top folder of this worktree. */
	readonly root: string;
	/** The .git folder that all worktrees share. */
	readonly common: string;
	#lookup: Lookup;

	private constructor(root: string, common: string) {
		this.root = root;
		this.common = common;
		this.#lookup = new Lookup(root);
	}

	/** Finds the repository that a folder is in. */
	static async open(path: string): Promise<Git> {
		const ask = async (what: string) =>
			(await exec(["rev-parse", "--path-format=absolute", what], path)).toString().replace(/\r?\n$/, "");
		const version = (await exec(["version"], path)).toString();
		const [major = 0, minor = 0] = (/\d+\.\d+/.exec(version)?.[0] ?? "").split(".").map(Number);
		if (major < 2 || (major === 2 && minor < 36)) {
			throw new Error(`Crosstie needs git 2.36 or newer. This is ${version.trim()}.`);
		}
		const top = await ask("--show-toplevel").catch((error: Error) => {
			if (!/must be run in a work tree/.test(error.message)) throw error;
			throw new Error(
				"There are no files here, only git's own. Go to a folder where a branch is checked out.",
			);
		});
		return new Git(top, await ask("--git-common-dir"));
	}

	/** Runs git and gives what it printed. Rejects with a GitError when it fails. */
	async run(args: string[], options?: RunOptions): Promise<string> {
		return (await this.bytes(args, options)).toString();
	}
	bytes(args: string[], options?: RunOptions): Promise<Buffer> {
		return exec(args, options?.cwd ?? this.root, options);
	}

	/** What a name stands for ("HEAD", "a1b2c3d:src/a.ts"), or null. No new process: ask as often as you like. */
	info(name: string): Promise<Found | null> {
		return this.#lookup.ask("info", name);
	}
	/** The same, with the content. */
	read(name: string): Promise<Read | null> {
		return this.#lookup.ask("contents", name) as Promise<Read | null>;
	}

	close() {
		this.#lookup.close();
	}
}

/** How long to leave a remote alone that didn't answer. */
const ALONE = 60_000;

type Question = {
	name: string;
	contents: boolean;
	resolve: (found: Found | Read | null) => void;
	reject: (error: Error) => void;
};

/** A `git cat-file` that stays open. Answers come in the order of the questions. */
class Lookup {
	#cwd: string;
	#child: ChildProcessWithoutNullStreams | null = null;
	#waiting: Question[] = [];
	#chunks: Buffer[] = [];
	#held = 0;
	/** The object whose content is on its way. */
	#found: Found | null = null;
	#closed = false;
	/** Until then we don't try the remote of a partial clone. */
	#alone = 0;

	constructor(cwd: string) {
		this.#cwd = cwd;
	}

	ask(command: "info" | "contents", name: string): Promise<Found | Read | null> {
		if (this.#closed) return Promise.reject(new Error("This repository was closed."));
		// One question is one line. Git couldn't find a name with a line break this way.
		if (!name || /[\n\0]/.test(name)) return Promise.resolve(null);
		return new Promise((resolve, reject) => {
			const child = this.#child ?? this.#start();
			if (this.#waiting.length === 0) this.#hold(child, true);
			this.#waiting.push({ name, contents: command === "contents", resolve, reject });
			child.stdin.write(`${command} ${name}\n`);
		});
	}

	#start() {
		// No protocol is allowed, so git gives up at once instead of trying the remote for each object.
		const env = environment(Date.now() < this.#alone ? { GIT_ALLOW_PROTOCOL: "none" } : {});
		const child = spawn("git", [...NO_PROGRAMS, "cat-file", "--batch-command"], { cwd: this.#cwd, env });
		this.#child = child;
		let stderr = "";
		child.stderr.on("data", (data) => {
			stderr = (stderr + data).slice(-2000);
		});
		child.stdin.on("error", () => {});
		child.stdout.on("data", (data: Buffer) => this.#take(data));
		const ended = (code: number | string) => {
			if (this.#child !== child) return;
			this.#child = null;
			const error = new GitError(["cat-file"], code, stderr);
			const waiting = this.#waiting;
			if (!error.isAway || waiting.length === 0) return this.#fail(error);
			// The first question was about something we can't get. That is no answer to the others.
			this.#waiting = [];
			this.#keep(Buffer.alloc(0));
			this.#found = null;
			this.#alone = Date.now() + ALONE;
			waiting.shift()!.resolve(null);
			for (const { contents, name, resolve, reject } of waiting) {
				this.ask(contents ? "contents" : "info", name).then(resolve, reject);
			}
		};
		child.on("error", (error: NodeJS.ErrnoException) => ended(error.code ?? "error"));
		child.on("close", (code, signal) => ended(code ?? signal ?? "stopped"));
		return child;
	}

	/** Only a question that waits for its answer keeps our process alive. */
	#hold(child: ChildProcessWithoutNullStreams, on: boolean) {
		const what = on ? "ref" : "unref";
		child[what]();
		for (const pipe of [child.stdin, child.stdout, child.stderr]) (pipe as unknown as Socket)[what]();
	}

	#take(data: Buffer) {
		this.#chunks.push(data);
		this.#held += data.length;
		for (;;) {
			if (this.#found) {
				// The content, and a line break after it.
				if (this.#held < this.#found.size + 1) return;
				const all = this.#joined();
				const found = this.#found;
				this.#found = null;
				this.#keep(all.subarray(found.size + 1));
				// A copy: a slice would keep the whole chunk in memory for as long as someone holds it.
				this.#answer({ ...found, data: Buffer.from(all.subarray(0, found.size)) });
				continue;
			}
			const all = this.#joined();
			const end = all.indexOf(10);
			if (end < 0) return;
			const [, oid, type, size] =
				/^([0-9a-f]{40,64}) (blob|tree|commit|tag) (\d+)$/.exec(all.toString("utf8", 0, end)) ?? [];
			this.#keep(all.subarray(end + 1));
			if (!oid) this.#answer(null);
			else {
				const found = { oid, type, size: Number(size) } as Found;
				if (this.#waiting[0]?.contents) this.#found = found;
				else this.#answer(found);
			}
		}
	}
	#joined() {
		const all = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks);
		this.#chunks = [all];
		return all;
	}
	#keep(rest: Buffer) {
		this.#chunks = rest.length ? [rest] : [];
		this.#held = rest.length;
	}
	#answer(found: Found | Read | null) {
		this.#waiting.shift()?.resolve(found);
		if (this.#waiting.length === 0 && this.#child) this.#hold(this.#child, false);
	}
	#fail(error: Error) {
		const waiting = this.#waiting;
		this.#waiting = [];
		this.#keep(Buffer.alloc(0));
		this.#found = null;
		for (const question of waiting) question.reject(error);
	}

	close() {
		this.#closed = true;
		const child = this.#child;
		this.#child = null;
		child?.stdin.end();
		if (child) this.#hold(child, false);
		this.#fail(new Error("This repository was closed."));
	}
}
