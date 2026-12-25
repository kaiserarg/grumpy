// Children that left their process group, with setsid or as a daemon, and so outlive the signal to it.
// They are found by a mark in their environment. One that also wipes its environment gets away: only
// bubblewrap, which ends everything it holds, is sure.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { token } from "../secrets.ts";

const NAME = "ROUNDHOUSE_CHILD";
export type Mark = { env: Record<string, string>; end: () => Promise<number> };

/** Put `env` into the child's environment. `end` stops all that still have it, and gives how many. */
export function mark(): Mark {
	const text = `${NAME}=${token()}`;
	const [name, value] = text.split("=") as [string, string];
	return {
		env: { [name]: value },
		async end() {
			const ended = new Set<number>();
			// Again, because one may have started another meanwhile.
			for (let turn = 0; turn < 5; turn++) {
				const found = (await having(text)).filter((pid) => pid !== process.pid && !ended.has(pid));
				if (!found.length) break;
				for (const pid of found) {
					ended.add(pid);
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						// Gone by itself.
					}
				}
			}
			return ended.size;
		},
	};
}

async function having(text: string): Promise<number[]> {
	if (process.platform === "linux") {
		return readdirSync("/proc")
			.filter((name) => /^\d+$/.test(name))
			.filter((pid) => {
				try {
					return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(text);
				} catch {
					return false; // Somebody else's, or gone.
				}
			})
			.map(Number);
	}
	if (process.platform !== "darwin") return [];
	const list = await new Promise<string>((done) => {
		execFile("ps", ["-axEww", "-o", "pid=,command="], { maxBuffer: 64 << 20, timeout: 10_000 }, (_, out) =>
			done(out ?? ""),
		);
	});
	return list
		.split("\n")
		.filter((line) => line.includes(text))
		.map((line) => Number.parseInt(line, 10))
		.filter((pid) => pid > 1);
}
