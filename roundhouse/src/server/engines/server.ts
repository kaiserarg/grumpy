// One llama-server process: start it, know when it is ready, know why it stopped, and never leave it behind.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { token } from "../secrets.ts";

export type LocalServer = {
	pid: number;
	/** Without /v1 at the end. */
	url: string;
	/** The server answers only to who has this. Other pages and programs here don't. */
	key: string;
	/** Settles when the model is loaded, or fails with the reason. */
	ready: Promise<void>;
	/** Settles when the process is gone, whatever ended it. */
	exited: Promise<{ code: number | null; signal: string | null }>;
	/** The last lines it wrote. */
	log: () => string[];
	stop: () => Promise<void>;
};

export type StartOptions = {
	/** Absolute path of llama-server. */
	server: string;
	/** What the build needs, such as LD_LIBRARY_PATH. */
	env?: Record<string, string>;
	model: string;
	args?: string[];
	/** Where pid files go: `runFolder(hub.home)`. */
	folder: string;
	/** Stops it, also while it loads. */
	signal?: AbortSignal;
};

export const runFolder = (home: string) => join(home, "run");

const Leftover = z.object({
	pid: z.number().int().min(2),
	server: z.string(),
	model: z.string(),
	port: z.number().int(),
	hub: z.number().int(),
	hubCommand: z.string(),
});

/** Servers of this very process, so that a sweep leaves them alone. */
const ours = new Set<number>();
/** What a server may know about our environment. Keys stay out, and so do LLAMA_ARG_ settings meant for other uses. */
const passed =
	/^(PATH|HOME|TMPDIR|LANG|LC_\w+|LD_LIBRARY_PATH|SystemRoot|(CUDA|NVIDIA|HSA|HIP|ROCR|GGML|VK)_\w+)$/;

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolve(port));
		});
	});
}

function killGroup(child: ChildProcess, signal: "SIGTERM" | "SIGKILL") {
	if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
	try {
		process.kill(process.platform === "win32" ? child.pid : -child.pid, signal);
	} catch {
		child.kill(signal);
	}
}

/** Ends the server the moment the hub is gone, even by SIGKILL: its input closes then, and `read` returns. */
function guard(pid: number) {
	if (process.platform === "win32") return () => {};
	const child = spawn("/bin/sh", ["-c", 'read _; kill -9 "$1"', "roundhouse-guard", String(pid)], {
		detached: true,
		stdio: ["pipe", "ignore", "ignore"],
	});
	child.on("error", () => {});
	child.stdin.on("error", () => {});
	child.unref();
	return () => child.kill("SIGKILL");
}

export async function startServer(options: StartOptions): Promise<LocalServer> {
	options.signal?.throwIfAborted();
	const [port, hubCommand] = await Promise.all([freePort(), commandLine(process.pid)]);
	const key = token();
	const url = `http://127.0.0.1:${port}`;
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env)) if (value && passed.test(name)) env[name] = value;
	mkdirSync(options.folder, { recursive: true, mode: 0o700 });
	// Some forks don't read LLAMA_API_KEY, and an argument can be seen by every program here.
	const keyFile = join(options.folder, `${port}.key`);
	writeFileSync(keyFile, `${key}\n`, { mode: 0o600 });
	Object.assign(env, options.env, {
		// As settings instead of arguments, because an older build or a fork refuses arguments it doesn't know.
		LLAMA_ARG_UI: "0",
		LLAMA_ARG_CORS_ORIGINS: "localhost",
		LLAMA_ARG_OFFLINE: "1",
	});
	const child = spawn(
		options.server,
		[
			...["--model", options.model, "--host", "127.0.0.1", "--port", String(port)],
			...["--api-key-file", keyFile, ...(options.args ?? [])],
		],
		{ detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env },
	);
	const lines: string[] = [];
	for (const stream of [child.stdout, child.stderr]) {
		createInterface({ input: stream }).on("line", (line) => {
			lines.push(line.slice(0, 2000));
			if (lines.length > 500) lines.splice(0, 100);
		});
	}
	const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
		child.once("close", (code, signal) => resolve({ code, signal }));
		child.once("error", (error) => {
			lines.push(`error: ${error.message}`);
			resolve({ code: -1, signal: null });
		});
	});
	const pid = child.pid ?? 0;
	const file = join(options.folder, `${pid}.json`);
	let release = () => {};
	if (pid) {
		ours.add(pid);
		release = guard(pid);
		const note = { pid, server: options.server, model: options.model, port, hub: process.pid };
		writeFileSync(file, JSON.stringify({ ...note, hubCommand }), { mode: 0o600 });
	}

	let gone = false;
	const stop = async () => {
		killGroup(child, "SIGTERM");
		const force = setTimeout(() => killGroup(child, "SIGKILL"), 5000);
		await exited;
		clearTimeout(force);
	};
	const onAbort = () => void stop();
	options.signal?.addEventListener("abort", onAbort, { once: true });
	if (options.signal?.aborted) onAbort();
	void exited.then(() => {
		gone = true;
		release();
		ours.delete(pid);
		rmSync(file, { force: true });
		rmSync(keyFile, { force: true });
		options.signal?.removeEventListener("abort", onAbort);
	});

	const ready = (async () => {
		while (!gone) {
			const answer = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
			void answer?.body?.cancel();
			if (answer?.ok && !gone) {
				rmSync(keyFile, { force: true });
				if (await isOpen(url)) {
					await stop();
					throw new Error(
						"This engine's build answers without a key, so other programs and pages could use it. It was stopped.",
					);
				}
				return;
			}
			await Promise.race([wait(150), exited]);
		}
		throw new Error(reason(lines, await exited));
	})();
	ready.catch(() => {});
	return { pid, url, key, ready, exited, log: () => [...lines], stop };
}

const helps = new Map<string, Promise<string>>();
/** What a build says about its own arguments. Builds never change, so each is asked once. */
export function help(server: string, env: Record<string, string> = {}): Promise<string> {
	let said = helps.get(server);
	if (!said) {
		const path = process.env.PATH ?? "";
		said = promisify(execFile)(server, ["--help"], {
			timeout: 10_000,
			maxBuffer: 1 << 22,
			env: { PATH: path, ...env },
		}).then(
			({ stdout }) => stdout,
			(error: { stdout?: string }) => {
				helps.delete(server);
				return error.stdout ?? "";
			},
		);
		helps.set(server, said);
	}
	return said;
}

/** Whether it does work for someone without the key. */
async function isOpen(url: string): Promise<boolean> {
	const answer = await fetch(`${url}/tokenize`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: '{"content":"a"}',
		signal: AbortSignal.timeout(5000),
	}).catch(() => null);
	void answer?.body?.cancel();
	return answer?.ok === true;
}

/** Why a server stopped, in words, from what it wrote last. */
export function reason(lines: string[], ended: { code: number | null; signal: string | null }): string {
	const text = lines.join("\n");
	const kind = /unknown model architecture: '([^']{1,60})'/.exec(text)?.[1];
	if (kind) return `This engine's build doesn't know "${kind}" models. A newer build may.`;
	if (/unknown pre-tokenizer|missing tensor|wrong number of tensors|key not found in model/.test(text)) {
		return "This engine's build can't read this model file. A newer build may.";
	}
	if (/out of memory|failed to allocate|unable to allocate|ErrorOutOfDeviceMemory|bad_alloc/i.test(text)) {
		return "It ran out of memory. A shorter context or a smaller file needs less.";
	}
	const argument = /error: (invalid argument: \S{1,80}|unknown argument: \S{1,80})/.exec(text)?.[1];
	if (argument) return `This engine's build refused a setting: ${argument}.`;
	if (/error while loading shared libraries|Library not loaded/.test(text)) {
		return "This engine's build is missing a library. Build it again.";
	}
	if (/ENOENT/.test(text)) return "This engine's program is missing. Build it again.";
	if (ended.signal === "SIGKILL") return "The system stopped it, probably because memory ran out.";
	const said = lines
		// "0.01.476.262 E srv  load_model: failed" and "E srv load_model: failed" without the time.
		.map((line) => /^(?:[\d.]+ )?E (.*)$/.exec(line)?.[1] ?? /^error:.*|.*\bfailed to\b.*/i.exec(line)?.[0])
		.findLast((line) => line);
	if (said) return `It stopped: ${said.trim().replace(/\s+/g, " ").slice(0, 240)}`;
	return ended.signal ? `It crashed (${ended.signal}).` : `It stopped by itself (code ${ended.code}).`;
}

/** The command of a running process, or "" when there is none. */
export async function commandLine(pid: number): Promise<string> {
	try {
		if (process.platform === "linux") {
			return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
		}
		if (process.platform === "win32") return "";
		const { stdout } = await promisify(execFile)("ps", ["-ww", "-o", "command=", "-p", String(pid)]);
		return stdout.trim();
	} catch {
		return "";
	}
}

/**
 * Stops servers that an earlier hub left behind. The pid file alone isn't proof, since the system gives numbers out
 * again: the command has to be that server, with that model, on that port.
 */
export async function sweep(folder: string): Promise<number> {
	let stopped = 0;
	let names: string[] = [];
	try {
		names = readdirSync(folder).filter((name) => /^\d+\.json$/.test(name));
	} catch {
		return 0;
	}
	for (const name of readdirSync(folder).filter((one) => one.endsWith(".key"))) {
		// Read and deleted while a model loads, so one this old belongs to nobody.
		const path = join(folder, name);
		const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
		if (age > 60 * 60_000) rmSync(path, { force: true });
	}
	for (const name of names) {
		const path = join(folder, name);
		let left: z.infer<typeof Leftover> | undefined;
		try {
			left = Leftover.parse(JSON.parse(readFileSync(path, "utf8")));
		} catch {}
		if (left && ours.has(left.pid)) continue;
		if (
			left &&
			left.hub !== process.pid &&
			left.hubCommand &&
			(await commandLine(left.hub)) === left.hubCommand
		) {
			continue; // Another hub on the same folder is still using it.
		}
		const command = left ? await commandLine(left.pid) : "";
		if (
			left &&
			command.includes(basename(left.server)) &&
			command.includes(left.model) &&
			command.includes(`--port ${left.port}`)
		) {
			try {
				process.kill(left.pid, "SIGKILL");
				stopped++;
			} catch {}
		}
		rmSync(path, { force: true });
	}
	return stopped;
}
