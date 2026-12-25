// How much memory a model may use here. Asked again each time: other programs use it too.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { promisify } from "node:util";
import type { Machine } from "../../shared/local.ts";

const run = promisify(execFile);

/** What the answer is worked out from. Tests pass their own. */
export type Sources = {
	platform: string;
	arch: string;
	total: number;
	free: number;
	/** A file's text, or null when it isn't there. */
	file: (path: string) => Promise<string | null>;
	/** A program's output, or null when it isn't there or fails. */
	ask: (program: string, args: string[]) => Promise<string | null>;
};

const here = (): Sources => ({
	platform: process.platform,
	arch: process.arch,
	total: totalmem(),
	free: freemem(),
	file: (path) => readFile(path, "utf8").catch(() => null),
	ask: (program, args) =>
		run(program, args, { timeout: 4000, maxBuffer: 1 << 20 }).then(
			({ stdout }) => stdout,
			() => null,
		),
});

export async function machine(from: Sources = here()): Promise<Machine> {
	const [memory, gpus] = await Promise.all([
		from.platform === "linux" ? linux(from) : from.platform === "darwin" ? mac(from) : null,
		graphics(from),
	]);
	return {
		ram: memory?.ram ?? from.total,
		free: memory?.free ?? from.free,
		gpus,
		unified: from.platform === "darwin" && from.arch === "arm64",
	};
}

const field = (text: string | null, name: string) =>
	Number(new RegExp(`^${name}:?\\s+(\\d+)`, "m").exec(text ?? "")?.[1] ?? Number.NaN);

async function linux(from: Sources) {
	const info = await from.file("/proc/meminfo");
	let ram = field(info, "MemTotal") * 1024 || from.total;
	let free = field(info, "MemAvailable") * 1024 || from.free;
	// A container or a service can have less than the machine. Every group above ours can set a limit.
	const group = /^0::(\/.*)$/m.exec((await from.file("/proc/self/cgroup")) ?? "")?.[1] ?? "/";
	const names = group.split("/").filter(Boolean);
	const folders = names.map((_, i) => `/sys/fs/cgroup/${names.slice(0, i + 1).join("/")}`);
	for (const folder of ["/sys/fs/cgroup", ...folders]) {
		const max = Number(await from.file(`${folder}/memory.max`));
		if (!(max > 0)) continue;
		const used = Number(await from.file(`${folder}/memory.current`)) || 0;
		const files = field(await from.file(`${folder}/memory.stat`), "inactive_file") || 0;
		ram = Math.min(ram, max);
		free = Math.min(free, Math.max(0, max - used + files));
	}
	const old = Number(await from.file("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
	if (old > 0 && old < ram) {
		const used = Number(await from.file("/sys/fs/cgroup/memory/memory.usage_in_bytes")) || 0;
		ram = old;
		free = Math.min(free, Math.max(0, old - used));
	}
	return { ram, free };
}

async function mac(from: Sources) {
	const text = await from.ask("vm_stat", []);
	const page = Number(/page size of (\d+)/.exec(text ?? "")?.[1]);
	if (!page) return null;
	const pages = ["free", "inactive", "speculative", "purgeable"]
		.map((name) => field(text, `Pages ${name}`) || 0)
		.reduce((a, b) => a + b);
	return { ram: from.total, free: Math.min(from.total, pages * page) };
}

async function graphics(from: Sources): Promise<Machine["gpus"]> {
	if (from.platform === "darwin") return [];
	const mib = 1024 * 1024;
	const nvidia = await from.ask("nvidia-smi", [
		"--query-gpu=name,memory.total,memory.free",
		"--format=csv,noheader,nounits",
	]);
	const found = (nvidia ?? "").split("\n").flatMap((line) => {
		const [name, total, free] = line.split(",").map((part) => part.trim());
		// A GPU that shares the machine's memory answers [N/A].
		return name && Number(total) > 0
			? [{ name, total: Number(total) * mib, free: (Number(free) || 0) * mib }]
			: [];
	});
	if (found.length) return found;
	const amd = await from.ask("rocm-smi", ["--showmeminfo", "vram", "--json"]);
	try {
		return Object.entries(JSON.parse(amd ?? "{}") as Record<string, Record<string, string>>).flatMap(
			([card, values]) => {
				const total = Number(values["VRAM Total Memory (B)"]);
				const used = Number(values["VRAM Total Used Memory (B)"]) || 0;
				// Graphics built into a processor report a small carve-out that is no use for a model.
				return total > 2 ** 31 ? [{ name: `AMD ${card}`, total, free: Math.max(0, total - used) }] : [];
			},
		);
	} catch {
		return [];
	}
}
