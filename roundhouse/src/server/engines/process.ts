// Children that take long: a group of their own so all of it can be stopped, few variables, little priority.
import { type SpawnOptions, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { searchPath, which } from "./recipe.ts";

/** A build is somebody else's code. It gets what a compiler needs, and none of the hub's own variables. */
const passed =
	/^(HOME|USER|LANG|LC_\w+|TMPDIR|TERM|CC|CXX|CFLAGS|CXXFLAGS|LDFLAGS|SDKROOT|DEVELOPER_DIR|CUDA\w*|VULKAN_SDK|XDG_\w+|(https?|no|all)_proxy|SSL_CERT_(FILE|DIR)|GIT_SSL_CAINFO|CURL_CA_BUNDLE)$/i;
export const cleanEnv = (more: Record<string, string> = {}): Record<string, string> => ({
	...Object.fromEntries(
		Object.entries(process.env).filter((pair): pair is [string, string] => passed.test(pair[0])),
	),
	PATH: searchPath(),
	...more,
});

export class Failed extends Error {
	/** The end of what it wrote to its error output. */
	output: string;
	constructor(message: string, output = "") {
		super(message);
		this.name = "Failed";
		this.output = output;
	}
}

/** Ends a whole process group: asks first, and insists after three seconds. */
function endGroup(pid: number, ended: () => boolean) {
	const send = (signal: NodeJS.Signals) => {
		try {
			process.kill(-pid, signal);
		} catch {}
	};
	send("SIGTERM");
	const insist = setTimeout(() => !ended() && send("SIGKILL"), 3000);
	insist.unref();
}

/** Runs one command to its end. Output goes to `line`. Aborting stops everything it started, and waits for that. */
export function run(
	command: string,
	args: string[],
	options: {
		cwd?: string;
		env?: Record<string, string>;
		signal: AbortSignal;
		line?: (text: string) => void;
		/** Written while it runs, so that what a killed hub left behind can be found. */
		pidFile?: string;
		gentle?: boolean;
	},
): Promise<string> {
	const gentle = options.gentle && which("nice");
	const spawnOptions: SpawnOptions = {
		cwd: options.cwd,
		env: options.env ?? cleanEnv(),
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	};
	return new Promise((resolve, reject) => {
		if (options.signal.aborted) return reject(new Failed("Stopped."));
		const child = gentle
			? spawn(gentle, ["-n", "15", command, ...args], spawnOptions)
			: spawn(command, args, spawnOptions);
		let out = "";
		let errors = "";
		let ended = false;
		const stop = () => child.pid && endGroup(child.pid, () => ended);
		options.signal.addEventListener("abort", stop, { once: true });
		if (options.pidFile && child.pid) writeFileSync(options.pidFile, String(child.pid));
		for (const stream of [child.stdout!, child.stderr!]) {
			let rest = "";
			stream.setEncoding("utf8");
			stream.on("data", (chunk: string) => {
				if (stream === child.stdout && out.length < 4e6) out += chunk;
				if (stream === child.stderr) errors = (errors + chunk).slice(-4000);
				if (!options.line) return;
				const lines = (rest + chunk).split(/\r?\n|\r/);
				rest = lines.pop()!.slice(-10_000);
				for (const line of lines) options.line(line);
			});
			stream.on("end", () => rest && options.line?.(rest));
		}
		const finish = (error?: Failed) => {
			if (ended) return;
			ended = true;
			options.signal.removeEventListener("abort", stop);
			// The command is gone, but one it started may not have listened.
			if (options.signal.aborted && child.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {}
			}
			if (options.pidFile) rmSync(options.pidFile, { force: true });
			if (error) reject(error);
			else resolve(out);
		};
		child.on("error", (error: NodeJS.ErrnoException) =>
			finish(new Failed(error.code === "ENOENT" ? `${command} isn't installed.` : error.message)),
		);
		child.on("close", (code, signal) => {
			if (options.signal.aborted) finish(new Failed("Stopped."));
			else if (code === 0) finish();
			else finish(new Failed(`${command} ended with ${signal ?? `code ${code}`}.`, errors));
		});
	});
}

/**
 * Stops what a hub that was killed left running. The number may belong to another program by now,
 * so its command line has to name `mark` (the build's own folder).
 */
export async function endLeftover(pidFile: string, mark: string) {
	if (!existsSync(pidFile)) return;
	const pid = Number(readFileSync(pidFile, "utf8"));
	rmSync(pidFile, { force: true });
	if (!Number.isInteger(pid) || pid < 2) return;
	const command = await run("ps", ["-ww", "-o", "command=", "-p", String(pid)], {
		signal: AbortSignal.timeout(5000),
	}).catch(() => "");
	if (!command.includes(mark)) return;
	try {
		process.kill(-pid, "SIGKILL");
	} catch {}
}
