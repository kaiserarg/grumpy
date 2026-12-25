import { readdir, readFile, statfs } from "node:fs/promises";
import { arch, availableParallelism, hostname, loadavg, release, uptime } from "node:os";
import type { Executors } from "./registry.ts";
import { hideInArguments } from "./secrets.ts";

const read = (path: string) => readFile(path, "utf8").catch(() => "");
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function duration(seconds: number) {
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (days) return `${days} d ${hours} h`;
	return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
}

/** Folders where real disks are attached. /proc/mounts writes spaces and such as "\040". */
export function disksIn(mounts: string) {
	const seen = new Set<string>();
	const folders: string[] = [];
	for (const line of mounts.split("\n")) {
		const [device = "", folder = "", type = ""] = line.split(" ");
		// Read-only images, which are always full.
		if (/^(?:squashfs|erofs|iso9660)$/.test(type)) continue;
		// One disk can be attached many times. The first is enough.
		if (!device.startsWith("/dev/") || device.startsWith("/dev/loop") || seen.has(device)) continue;
		seen.add(device);
		folders.push(
			folder.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(Number.parseInt(code, 8))),
		);
	}
	return folders.includes("/") ? folders : ["/", ...folders];
}

async function info() {
	const [system, memory, mounts] = await Promise.all(
		["/etc/os-release", "/proc/meminfo", "/proc/mounts"].map(read),
	);
	const kb = (name: string) =>
		Number(new RegExp(`^${name}: +(\\d+)`, "m").exec(memory ?? "")?.[1] ?? 0) * 1024;
	const lines = [
		`Name: ${hostname()}`,
		`System: ${/^PRETTY_NAME="?([^"\n]*)/m.exec(system ?? "")?.[1] ?? "Linux"}`,
		`Kernel: ${release()} (${arch()})`,
		`Time: ${new Date().toISOString()}`,
		`Up for: ${duration(uptime())}`,
		`Processors: ${availableParallelism()}, load ${loadavg()
			.map((load) => load.toFixed(2))
			.join(" ")} over 1, 5 and 15 minutes`,
		`Memory: ${gb(kb("MemAvailable"))} free of ${gb(kb("MemTotal"))}`,
		`Swap: ${gb(kb("SwapFree"))} free of ${gb(kb("SwapTotal"))}`,
	];
	for (const folder of disksIn(mounts ?? "").slice(0, 20)) {
		const disk = await statfs(folder).catch(() => null);
		if (!disk?.blocks) continue;
		const used = Math.round((1 - disk.bavail / disk.blocks) * 100);
		lines.push(
			`Disk ${folder}: ${gb(disk.bavail * disk.bsize)} free of ${gb(disk.blocks * disk.bsize)}, ${used}% used`,
		);
	}
	return lines.join("\n");
}

/** One line of /proc/PID/stat. The program's name is in brackets, and can itself hold spaces and brackets. */
export function parseStat(stat: string) {
	const open = stat.indexOf("(");
	const close = stat.lastIndexOf(")");
	const rest = stat.slice(close + 2).split(" ");
	return {
		name: stat.slice(open + 1, close),
		state: rest[0] ?? "",
		parent: rest[1] ?? "",
		/** In hundredths of a second since the server started. */
		started: Number(rest[19] ?? 0),
		pages: Number(rest[21] ?? 0),
	};
}

/** What a program was started with, secrets hidden. Programs that rename themselves put it in one text. */
export function commandOf(cmdline: string) {
	const parts = cmdline.replace(/\0+$/, "").split("\0");
	const list = parts.length === 1 ? (parts[0] ?? "").split(" ") : parts;
	const { list: cleaned, hidden } = hideInArguments(list);
	const text = cleaned.join(" ").replace(/\s+/g, " ").trim();
	return { text: text.length > 500 ? `${text.slice(0, 500).toWellFormed()}...` : text, hidden };
}

const MAX_PROCESSES = 500;
const PAGE = 4096;

async function processes() {
	const users = new Map(
		(await read("/etc/passwd")).split("\n").map((line) => {
			const [name = "", , id = ""] = line.split(":");
			return [id, name];
		}),
	);
	const now = uptime();
	const found: { memory: number; row: (string | null)[]; hidden: number }[] = [];
	for (const pid of await readdir("/proc")) {
		if (!/^\d+$/.test(pid)) continue;
		// It may end while we look.
		const [stat = "", cmdline = "", status = ""] = await Promise.all(
			["stat", "cmdline", "status"].map((file) => read(`/proc/${pid}/${file}`)),
		);
		if (!stat) continue;
		const { name, state, parent, started, pages } = parseStat(stat);
		// The kernel's own have no command and use no memory.
		if (!cmdline && state !== "Z" && pages === 0) continue;
		const user = /^Uid:\s+(\d+)/m.exec(status)?.[1] ?? "";
		const command = cmdline ? commandOf(cmdline) : { text: `[${name}]`, hidden: 0 };
		const memory = pages * PAGE;
		found.push({
			memory,
			hidden: command.hidden,
			row: [
				pid,
				parent,
				users.get(user) || user,
				state,
				(memory / 1024 ** 2).toFixed(1),
				duration(Math.max(0, now - started / 100)),
				command.text,
			],
		});
	}
	return found.sort((a, b) => b.memory - a.memory);
}

export const hostExecutors = {
	"host.info": async () => ({ type: "text", text: await info(), truncated: false, hidden: 0 }),
	"host.processes": async () => {
		const all = await processes();
		const shown = all.slice(0, MAX_PROCESSES);
		return {
			type: "rows",
			columns: ["pid", "parent", "user", "state", "memory_mb", "running_for", "command"],
			rows: shown.map(({ row }) => row),
			truncated: all.length > shown.length,
			hidden: shown.reduce((sum, { hidden }) => sum + hidden, 0),
		};
	},
} satisfies Executors;
