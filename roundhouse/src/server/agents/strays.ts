// Children that left their process group, with setsid or as a daemon, and so outlive the signal to it.
// They are found by a mark in their environment, or in bubblewrap's arguments. One that also wipes its environment gets away: only
// bubblewrap, which ends everything it holds, is sure.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { token } from "../secrets.ts";

export const NAME = "ROUNDHOUSE_CHILD";
export type Mark = { id: string; env: Record<string, string>; end: () => Promise<number> };

/** Put `env` into the child's environment. `end` stops all that still have it, and gives how many. */
export function mark(): Mark {
	const id = token();
	return {
		id,
		env: { [NAME]: id },
		async end() {
			const ended = new Set<number>();
			// Again, because one may have started another meanwhile.
			for (let turn = 0; turn < 5; turn++) {
				const found = (await having(id)).filter((pid) => pid !== process.pid && !ended.has(pid));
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

async function having(id: string): Promise<number[]> {
	const text = `${NAME}=${id}`;
	if (process.platform === "linux") {
		return readdirSync("/proc")
			.filter((name) => /^\d+$/.test(name))
			.filter((pid) => {
				try {
					if (readFileSync(`/proc/${pid}/cmdline`, "latin1").split("\0").includes(id)) return true;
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
