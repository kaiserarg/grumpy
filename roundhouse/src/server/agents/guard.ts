// Programs that end with the hub, however the hub ends. bubblewrap does this by itself, except
// while it starts; without it, or for a program that runs outside of it, nothing would stop them after a `kill -9`.
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export type Guarded = {
	child: ChildProcess & { stdout: Readable; stderr: Readable };
	/** Call it once the group has ended by itself, before the system can use its number again. */
	release: () => void;
};

/** Starts a program in a process group of its own, which is killed the moment the hub is gone. */
export function spawnGuarded(
	path: string,
	args: string[],
	/** `mark` is in the command line of all that has to go, also of what left the group. For Linux. */
	options: Pick<SpawnOptions, "cwd" | "env"> & { stdin?: "ignore" | "pipe"; mark?: string },
): Guarded {
	const { stdin = "ignore", mark, ...rest } = options;
	if (process.platform === "win32")
		return {
			child: spawn(path, args, { ...rest, stdio: [stdin, "pipe", "pipe"] }) as Guarded["child"],
			release: () => {},
		};
	// It waits for a word from us, so that the hub can't be killed after it started and before it had its guard.
	const child = spawn("/bin/sh", ["-c", 'read _ <&3 && exec "$@" 3<&-', "roundhouse", path, ...args], {
		...rest,
		detached: true,
		stdio: [stdin, "pipe", "pipe", "pipe"],
	}) as Guarded["child"];
	const word = child.stdio[3] as Writable;
	word.on("error", () => {});
	const release = guardGroup(child.pid, mark);
	word.end("go\n");
	return { child, release };
}

/** More than once, because one that is being killed may just have started another. */
const sweep = `for turn in 1 2 3; do
	for file in $(grep -lsF -e "$2" /proc/[0-9]*/cmdline); do
		pid=\${file#/proc/}; pid=\${pid%/cmdline}
		[ "$pid" = "$$" ] || kill -9 "$pid"
	done
	sleep 0.1
done`;

/** Its input closes when the hub is gone, and `read` returns. */
function guardGroup(pid: number | undefined, mark?: string): () => void {
	if (!pid) return () => {};
	// Without a "--" before the number: dash takes that for a number too, and fails.
	const script = `read _; kill -9 "-$1"${mark ? `\n${sweep}` : ""}`;
	const child = spawn("/bin/sh", ["-c", script, "roundhouse-guard", String(pid), mark ?? ""], {
		detached: true,
		stdio: ["pipe", "ignore", "ignore"],
	});
	child.on("error", () => {});
	child.stdin.on("error", () => {});
	child.unref();
	return () => void child.kill("SIGKILL");
}
