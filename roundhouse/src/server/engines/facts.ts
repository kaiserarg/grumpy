// What this machine is, as far as engines differ about it. Only facts here: what follows from them is in catalogue.ts.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";

export type Facts = {
	platform: string;
	arch: string;
	/** "26.4.1", on a Mac. */
	macos: string | null;
	/** "Apple M3 Pro", on a Mac. */
	chip: string | null;
	/** The C library's version, on Linux. */
	glibc: string | null;
	/** Whether an x64 processor has AVX2. Null where that wasn't found out. */
	avx2: boolean | null;
	/** `compute` is NVIDIA's compute capability: 8.6 is an RTX 3090, 12.0 the RTX 50 series. */
	nvidia: { name: string; compute: number; driver: number }[];
	/** An AMD graphics part is there. Which one isn't known. */
	amd: boolean;
};

const ask = (program: string, args: string[]) =>
	promisify(execFile)(program, args, { timeout: 5000 }).then(
		({ stdout }) => stdout.trim(),
		() => "",
	);

/** What nvidia-smi says, a line for each card. */
export const cards = (said: string): Facts["nvidia"] =>
	said.split("\n").flatMap((line) => {
		const [name, compute, driver] = line.split(",").map((part) => part.trim());
		return name && Number(compute) > 0
			? [{ name, compute: Number(compute), driver: Number.parseFloat(driver ?? "") || 0 }]
			: [];
	});

async function amd(): Promise<boolean> {
	const names = await readdir("/sys/class/drm").catch(() => []);
	const vendors = await Promise.all(
		names
			.filter((name) => /^card\d+$/.test(name))
			.map((name) => readFile(`/sys/class/drm/${name}/device/vendor`, "utf8").catch(() => "")),
	);
	return vendors.some((vendor) => vendor.trim() === "0x1002");
}

function glibc(): string | null {
	const { header } = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
	return header?.glibcVersionRuntime ?? null;
}

async function gather(): Promise<Facts> {
	const { platform, arch } = process;
	const mac = platform === "darwin";
	const linux = platform === "linux";
	const query = ["--query-gpu=name,compute_cap,driver_version", "--format=csv,noheader"];
	const [macos, chip, smi, hasAmd, cpu] = await Promise.all([
		mac ? ask("sw_vers", ["-productVersion"]) : "",
		mac ? ask("sysctl", ["-n", "machdep.cpu.brand_string"]) : "",
		linux ? ask("nvidia-smi", query) : "",
		linux && amd(),
		linux && arch === "x64" ? readFile("/proc/cpuinfo", "utf8").catch(() => "") : "",
	]);
	return {
		platform,
		arch,
		macos: macos || null,
		chip: chip || null,
		glibc: linux ? glibc() : null,
		avx2: cpu ? /\bavx2\b/.test(cpu) : null,
		nvidia: cards(smi),
		amd: hasAmd,
	};
}

let known: { at: number; facts: Promise<Facts> } | undefined;
/** Asked again after a minute: a driver can be installed while the hub runs. */
export function facts(): Promise<Facts> {
	if (!known || Date.now() - known.at > 60_000) known = { at: Date.now(), facts: gather() };
	return known.facts;
}
