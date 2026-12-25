// What `pnpm start` needs to know before there is a hub: whether the port is free, who has it, and how to open a browser.
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { promisify } from "node:util";

const run = promisify(execFile);

export const isFree = (port: number) =>
	new Promise<boolean>((done) => {
		const probe = createServer();
		probe.once("error", () => done(false));
		probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
	});

export async function nextFree(port: number): Promise<number | null> {
	for (let next = port + 1; next < Math.min(port + 50, 65536); next++) if (await isFree(next)) return next;
	return null;
}

/** Whether what has the port is a Roundhouse. */
export async function isRoundhouse(port: number): Promise<boolean> {
	const answer = await fetch(`http://127.0.0.1:${port}/api/settings`, {
		signal: AbortSignal.timeout(1500),
		redirect: "manual",
	}).catch(() => null);
	if (answer?.status !== 401) return false;
	return (await answer.text().catch(() => "")).includes("Open the link that the hub printed");
}

/** The name of the program that listens there, such as "node (process 4711)". Null when the system won't say. */
export async function whoHas(port: number): Promise<string | null> {
	const ask = async (command: string, args: string[], read: RegExp) => {
		const { stdout } = await run(command, args, { timeout: 3000 }).catch(() => ({ stdout: "" }));
		return read.exec(stdout)?.groups;
	};
	const found =
		(await ask(
			"lsof",
			["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"],
			/^p(?<pid>\d+)\n(?:.*\n)*?c(?<name>.+)$/m,
		)) ?? (await ask("ss", ["-Hltnp", `sport = :${port}`], /users:\(\("(?<name>[^"]+)",pid=(?<pid>\d+)/));
	return found ? `${found.name} (process ${found.pid})` : null;
}

/** Only for a person at this machine: not over SSH, not in a script. Says whether it tried. */
export function openBrowser(url: string): boolean {
	const { env, platform, stdout } = process;
	if (!stdout.isTTY || env.CI || env.SSH_CONNECTION || env.ROUNDHOUSE_OPEN === "0") return false;
	if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
	const [command, args] =
		platform === "darwin"
			? ["open", [url]]
			: platform === "win32"
				? ["rundll32", ["url.dll,FileProtocolHandler", url]]
				: ["xdg-open", [url]];
	const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
	child.on("error", () => {}); // the link is printed anyway
	child.unref();
	return true;
}
