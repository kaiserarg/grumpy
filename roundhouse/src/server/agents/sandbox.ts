// Runs commands that the hub did not write: an agent's own, a project's checks and setup, proofs from memory.
// Inside, only the worktree can be written. Home folders, the hub's folder and sockets are not there at all,
// the environment starts empty, and there is no network unless the caller allows it.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Hub } from "../hub.ts";
import { removeFolder } from "../remove.ts";
import { spawnGuarded } from "./guard.ts";
import { mark, NAME } from "./strays.ts";

export type SandboxKind = "bwrap" | "seatbelt" | "none";
/** `why` says what is missing, in words for a person, when the kind is "none". */
export type Sandbox = { kind: SandboxKind; why?: string };

export type Command = {
	/** Given to bash (or sh). */
	command: string;
	/** The worktree: the one folder that can be written. Its .git can't. */
	root: string;
	/** Where to start, inside `root`. Default: `root`. */
	cwd?: string;
	/** Kept between commands for package managers, so an install isn't a new download each time. One per project. */
	cache?: string;
	network?: boolean;
	/** Added to the allowlisted environment. */
	env?: Record<string, string>;
	/** Default 2 minutes. The whole process group is killed at the end of it. */
	timeoutMs?: number;
	/** Characters of output kept: the start and the end. Default 400 000. */
	keep?: number;
	signal?: AbortSignal;
	onOutput?: (text: string) => void;
	/**
	 * What to do when this machine has no sandbox. Default: refuse with NoSandbox.
	 * True only for commands a person wrote or said yes to.
	 */
	unsandboxed?: boolean;
};
export type Ran = {
	/** Null when it was killed. */
	code: number | null;
	/** What it wrote to stdout and stderr, in order. */
	output: string;
	/** Characters left out of the middle of `output`. */
	cut: number;
	ended: "exit" | "timeout" | "stopped";
	ms: number;
	sandbox: SandboxKind;
};

export class NoSandbox extends Error {
	constructor(why = "This machine has no working sandbox.") {
		super(why);
		this.name = "NoSandbox";
	}
}

/** The one `cache` of a project, for its setup, its checks and its agents. */
export const cacheOf = (hub: Pick<Hub, "home">, project: string) => join(hub.home, "cache", project);

const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};
const within = (path: string, folder: string) =>
	path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

const tries = new Map<string, Promise<Sandbox>>();

/** Which sandbox works here. Found out by using it once, because having the program doesn't mean having the rights. */
export function sandbox(hub: Pick<Hub, "home">): Promise<Sandbox> {
	const key = `${hub.home}\n${process.env.PATH}`;
	let found = tries.get(key);
	if (!found) {
		found = tryOut(hub);
		tries.set(key, found);
		// It may be installed any minute, and nobody should have to restart the hub for that.
		void found.then(({ kind }) => {
			if (kind === "none") setTimeout(() => tries.delete(key), 60_000).unref();
		});
	}
	return found;
}

async function tryOut(hub: Pick<Hub, "home">): Promise<Sandbox> {
	const kind = process.platform === "linux" ? "bwrap" : process.platform === "darwin" ? "seatbelt" : null;
	if (!kind) return { kind: "none", why: `There is no sandbox for ${process.platform}.` };
	const absent =
		kind === "bwrap"
			? "To have commands run in a sandbox without being asked, install the package bubblewrap."
			: "sandbox-exec is missing from this Mac.";
	mkdirSync(hub.home, { recursive: true, mode: 0o700 });
	const folder = mkdtempSync(join(hub.home, "try-"));
	const root = join(folder, "inside");
	const outside = join(folder, "outside");
	mkdirSync(root);
	writeFileSync(outside, "hidden");
	try {
		const ran = await start(hub, kind, {
			command: `echo a > mine; cat "$OUTSIDE"; echo b > "$OUTSIDE"; echo fenced`,
			root,
			env: { OUTSIDE: outside },
			timeoutMs: 10_000,
		});
		const works =
			ran.output.includes("fenced") &&
			!ran.output.includes("hidden") &&
			readFileSync(outside, "utf8") === "hidden" &&
			existsSync(join(root, "mine"));
		if (works) return { kind };
		if (ran.code === 127) return { kind: "none", why: absent };
		return { kind: "none", why: reason(kind, ran.output) };
	} catch (error) {
		return { kind: "none", why: reason(kind, String(error)) };
	} finally {
		await removeFolder(folder);
	}
}
function reason(kind: SandboxKind, output: string) {
	const said = output.trim().split("\n").at(-1)?.slice(0, 200) || "no reason given";
	if (kind === "seatbelt") return `sandbox-exec doesn't work here: ${said}`;
	const setting = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
	const ubuntu = existsSync(setting) && readFileSync(setting, "utf8").trim() === "1";
	return `bubblewrap is installed but isn't allowed to work here${ubuntu ? ", because this system asks for an AppArmor profile for it" : ""}: ${said}`;
}

/** Runs one command to its end. Rejects only when it could not be started; a failing command is a normal result. */
export async function run(hub: Pick<Hub, "home" | "closing">, input: Command): Promise<Ran> {
	const { kind, why } = await sandbox(hub);
	if (kind === "none" && !input.unsandboxed) throw new NoSandbox(why);
	const signal = input.signal ? AbortSignal.any([input.signal, hub.closing]) : hub.closing;
	return start(hub, kind, { ...input, signal });
}

async function start(hub: Pick<Hub, "home">, kind: SandboxKind, input: Command): Promise<Ran> {
	const root = real(input.root);
	const cwd = real(resolve(root, input.cwd ?? "."));
	if (!within(cwd, root)) throw new Error("A command has to start inside its worktree.");
	for (const folder of [homedir(), hub.home])
		if (within(real(folder), root))
			throw new Error(`${root} holds private folders, so commands can't run in it.`);
	if (input.signal?.aborted)
		return { code: null, output: "", cut: 0, ended: "stopped", ms: 0, sandbox: kind };
	if (input.cache) mkdirSync(input.cache, { recursive: true });
	const cache = input.cache && real(input.cache);
	// Without the private /tmp that bubblewrap makes, a command gets a folder of its own, which is also its home.
	const scratch = kind === "bwrap" ? null : real(mkdtempSync(join(tmpdir(), "rh-run-")));
	const undo: (() => void | Promise<void>)[] = [];
	// Without bubblewrap a command can leave its process group. With it, all inside ends together, but bubblewrap is
	// two processes, and the inner one doesn't notice when the outer one is killed in its first milliseconds.
	const strays = mark();
	if (scratch) undo.push(() => removeFolder(scratch));
	try {
		const plan: Plan = { hub: real(hub.home), root, cwd, cache, network: !!input.network, scratch, undo };
		const shell = [existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh", "-c", input.command];
		const line =
			kind === "bwrap"
				? // The mark again, because arguments can be read from outside at any time.
					["bwrap", "--setenv", NAME, strays.id, ...bubblewrap(plan), ...shell]
				: kind === "seatbelt"
					? ["/usr/bin/sandbox-exec", ...seatbelt(plan), ...shell]
					: shell;
		return {
			...(await watch(
				line,
				cwd,
				{ ...environment({ ...input, cache }, scratch), ...strays.env },
				input,
				strays.id,
			)),
			sandbox: kind,
		};
	} finally {
		await strays.end();
		for (const work of undo) await work();
	}
}

function watch(line: string[], cwd: string, env: Record<string, string>, input: Command, mark: string) {
	return new Promise<Omit<Ran, "sandbox">>((done, fail) => {
		const began = performance.now();
		// Its own process group, so that everything it starts can be ended together.
		const { child, release } = spawnGuarded(line[0]!, line.slice(1), { cwd, env, mark });
		const kill = (name: NodeJS.Signals) => {
			try {
				if (child.pid) process.kill(-child.pid, name);
			} catch {
				// Already gone.
			}
		};
		let ended: Ran["ended"] = "exit";
		let force: NodeJS.Timeout | undefined;
		const end = (how: "timeout" | "stopped") => {
			if (ended !== "exit") return;
			ended = how;
			kill("SIGTERM");
			force = setTimeout(() => kill("SIGKILL"), 2000);
		};
		const stop = () => end("stopped");
		const timer = setTimeout(() => end("timeout"), input.timeoutMs ?? 120_000);
		input.signal?.addEventListener("abort", stop, { once: true });
		const over = () => {
			clearTimeout(timer);
			clearTimeout(force);
			input.signal?.removeEventListener("abort", stop);
		};

		const kept = new Kept(input.keep ?? 400_000);
		for (const stream of [child.stdout, child.stderr]) {
			const decoder = new StringDecoder("utf8");
			stream.on("data", (bytes: Buffer) => {
				const text = decoder.write(bytes);
				if (!text) return;
				kept.add(text);
				input.onOutput?.(text);
			});
		}
		child.once("error", (error) => {
			over();
			release();
			fail(error);
		});
		child.once("exit", () => {
			// What it left in the background ends with it, and must not hold the pipes open either.
			kill("SIGKILL");
			release();
			setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
			}, 500).unref();
		});
		child.once("close", (code) => {
			over();
			done({
				code: ended === "exit" ? code : null,
				...kept.end(),
				ended,
				ms: Math.round(performance.now() - began),
			});
		});
	});
}

/** The start and the end of a long output. */
class Kept {
	#head = "";
	#tail = "";
	#cut = 0;
	#half: number;
	constructor(size: number) {
		this.#half = Math.floor(size / 2);
	}
	add(text: string) {
		const room = this.#half - this.#head.length;
		this.#head += text.slice(0, room);
		this.#tail += text.slice(room);
		if (this.#tail.length > this.#half * 2) this.#trim();
	}
	#trim() {
		const over = Math.max(0, this.#tail.length - this.#half);
		this.#cut += over;
		this.#tail = this.#tail.slice(over);
	}
	end() {
		this.#trim();
		const gap = this.#cut ? `\n[... ${this.#cut} characters left out ...]\n` : "";
		return { output: this.#head + gap + this.#tail, cut: this.#cut };
	}
}

const passed = ["PATH", "LANG", "LANGUAGE", "TZ", "USER", "LOGNAME", "JAVA_HOME", "GOROOT"];
const passedWithNetwork = [
	...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY"].flatMap((name) => [name, name.toLowerCase()]),
	...["SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"],
];

/** Starts empty, so a variable that holds a key stays out without anyone having to know its name. */
function environment(input: Command, scratch: string | null): Record<string, string> {
	const home = real(homedir());
	const env: Record<string, string> = {
		HOME: scratch ?? home,
		TMPDIR: scratch ?? "/tmp",
		TERM: "dumb",
		NO_COLOR: "1",
		CI: "1",
		// Nobody is there to answer.
		GIT_TERMINAL_PROMPT: "0",
		GIT_PAGER: "cat",
		PAGER: "cat",
	};
	const names = [...passed, ...(input.network ? passedWithNetwork : [])];
	for (const [name, value] of Object.entries(process.env))
		if (value !== undefined && (names.includes(name) || name.startsWith("LC_"))) env[name] = value;
	const browsers = [".cache/ms-playwright", "Library/Caches/ms-playwright"].map((path) => join(home, path));
	const found = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsers.find((path) => existsSync(path));
	if (found) env.PLAYWRIGHT_BROWSERS_PATH = found;
	if (existsSync(join(home, ".rustup"))) env.RUSTUP_HOME = join(home, ".rustup");
	if (input.cache)
		Object.assign(env, {
			XDG_CACHE_HOME: input.cache,
			npm_config_cache: join(input.cache, "npm"),
			npm_config_store_dir: join(input.cache, "pnpm"),
			PIP_CACHE_DIR: join(input.cache, "pip"),
			UV_CACHE_DIR: join(input.cache, "uv"),
			CARGO_HOME: join(input.cache, "cargo"),
			GOMODCACHE: join(input.cache, "gomod"),
			GOCACHE: join(input.cache, "gobuild"),
		});
	return { ...env, ...input.env };
}

/** All paths are real ones. `undo` runs when the command is over. */
type Plan = {
	hub: string;
	root: string;
	cwd: string;
	cache?: string;
	network: boolean;
	scratch: string | null;
	undo: (() => void | Promise<void>)[];
};

/** Toolchains people keep in their home folder. Only what runs, not the folders beside it that hold sign-ins. */
const tools = [
	...[
		".nvm/versions",
		".fnm",
		".local/share/fnm",
		".volta/bin",
		".volta/tools",
		".asdf",
		".local/share/mise",
	],
	...[".bun/bin", ".deno/bin", ".cargo/bin", ".rustup", ".pyenv", ".rbenv", ".sdkman/candidates", ".juliaup"],
	...[".local/bin", ".local/share/uv/python", ".local/share/pnpm", ".cache/ms-playwright", "go/bin", "sdk"],
	...["Library/pnpm", "Library/Caches/ms-playwright"],
];

/** What must not be seen, and what inside that is needed after all. */
function fences(plan: Plan) {
	const home = real(homedir());
	const places = ["/home", "/root", "/Users", "/mnt", "/media", "/Volumes"].filter((path) =>
		existsSync(path),
	);
	const hidden = [...new Set([...places.map(real), home, plan.hub])].filter((path) => path !== "/").sort();
	const shown = tools.map((path) => join(home, path));
	for (const path of (process.env.PATH ?? "").split(delimiter))
		if (isAbsolute(path) && real(path) !== home && within(real(path), home)) shown.push(path);
	const git = gitFolders(plan.root);
	if (git) shown.push(git.common);
	if (plan.network) {
		shown.push("/etc/resolv.conf");
		for (const name of passedWithNetwork) {
			const path = process.env[name];
			if (path && isAbsolute(path)) shown.push(path);
		}
	}
	const there = [...new Set(shown.filter((path) => existsSync(path)).map(real))];
	// Nothing on that list may open up a hidden folder as a whole.
	return { hidden, shown: there.filter((path) => !hidden.some((place) => within(place, path))).sort(), git };
}

/** The repository a worktree belongs to. Its folder is elsewhere, and git needs to read it. */
function gitFolders(root: string): { own: string; common: string } | null {
	const own = join(root, ".git");
	const repository = (path: string) => existsSync(join(path, "HEAD")) && existsSync(join(path, "objects"));
	if (repository(own)) return { own, common: real(own) };
	try {
		const folder = resolve(root, /^gitdir: (.+)$/m.exec(readFileSync(own, "utf8"))![1]!);
		const common = real(resolve(folder, readFileSync(join(folder, "commondir"), "utf8").trim()));
		return repository(common) ? { own, common } : null;
	} catch {
		return null;
	}
}

/** Lines of a git config that can hold a password or name a program that hands one out. */
const signIn = /:\/\/[^/\s"]*@|extraheader|helper\s*=|password|token/i;
/** The repository's own config, those of its worktrees, and those of its submodules, which are repositories in it. */
function configsWithSignIn(common: string): { path: string; text: string }[] {
	const paths: string[] = [];
	const names = (folder: string) =>
		existsSync(folder)
			? readdirSync(folder, { withFileTypes: true })
					.filter((entry) => entry.isDirectory())
					.map(({ name }) => join(folder, name))
			: [];
	const repository = (folder: string) => {
		paths.push(join(folder, "config"), join(folder, "config.worktree"));
		for (const tree of names(join(folder, "worktrees"))) paths.push(join(tree, "config.worktree"));
		submodules(join(folder, "modules"));
	};
	// "modules/libs/a": a submodule's name may have slashes in it.
	const submodules = (folder: string) => {
		for (const path of names(folder)) existsSync(join(path, "HEAD")) ? repository(path) : submodules(path);
	};
	repository(common);
	return paths.flatMap((path) => {
		const text = existsSync(path) ? readFileSync(path, "utf8") : "";
		return signIn.test(text) ? [{ path, text }] : [];
	});
}

function bubblewrap(plan: Plan): string[] {
	const { hidden, shown, git } = fences(plan);
	const args = ["--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL"];
	if (plan.network) args.push("--share-net");
	args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
	// /run has sockets, such as Docker's, and a read-only mount doesn't stop anyone from using those.
	for (const path of ["/tmp", "/var/tmp", "/run"]) if (existsSync(path)) args.push("--tmpfs", real(path));
	for (const path of hidden) args.push("--tmpfs", path);
	for (const path of shown) args.push("--ro-bind", path, path);
	args.push("--bind", plan.root, plan.root);
	if (plan.cache) args.push("--bind", plan.cache, plan.cache);
	if (git) {
		// Read-only, or an agent could point it at a repository whose settings run a program when the hub uses git.
		args.push("--ro-bind", git.own, git.own);
		for (const config of configsWithSignIn(git.common)) {
			const folder = mkdtempSync(join(tmpdir(), "rh-git-"));
			plan.undo.push(() => removeFolder(folder));
			const lines = config.text.split("\n").filter((line) => !signIn.test(line));
			writeFileSync(join(folder, "config"), lines.join("\n"), { mode: 0o600 });
			args.push("--ro-bind", join(folder, "config"), config.path);
		}
	}
	return [...args, "--chdir", plan.cwd, "--"];
}

/**
 * Arguments for sandbox-exec. Paths go in as parameters, so a quote in a folder's name can't change the rules.
 * Of the rules that fit, the last one counts.
 */
function seatbelt(plan: Plan): string[] {
	const { hidden, shown, git } = fences(plan);
	const params: string[] = [];
	const at = (path: string, how = "subpath") => {
		const name = `P${params.length / 2}`;
		params.push("-D", `${name}=${path}`);
		return `(${how} (param "${name}"))`;
	};
	const list = (paths: string[], how?: string) => paths.map((path) => at(path, how)).join(" ");
	const writable = [plan.root, plan.cache, plan.scratch].filter((path) => path != null);
	const above = new Set<string>();
	for (const path of [...writable, ...shown])
		for (let up = dirname(path); up !== dirname(up); up = dirname(up)) above.add(up);
	const configs = git ? configsWithSignIn(git.common) : [];
	const rules = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		'(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (subpath "/dev/fd"))',
		`(deny file-read* file-write* ${list([...hidden, real(tmpdir())])})`,
		// Programs look up each folder above the one they are in. That says it exists, not what is in it.
		above.size && `(allow file-read-metadata ${list([...above], "literal")})`,
		shown.length && `(allow file-read* ${list(shown)})`,
		`(allow file-read* file-write* ${list(writable)})`,
		git && `(deny file-write* ${list([git.own, git.common])})`,
		configs.length &&
			`(deny file-read* ${list(
				configs.map(({ path }) => path),
				"literal",
			)})`,
		// Ways to have a program outside the sandbox do the work.
		"(deny appleevent-send)",
		'(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.pasteboard.1"))',
		"(deny signal)",
		"(allow signal (target same-sandbox))",
		!plan.network && "(deny network*)",
	];
	return ["-p", rules.filter(Boolean).join("\n"), ...params];
}
