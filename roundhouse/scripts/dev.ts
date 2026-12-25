// The server restarts when its files change; Vite serves the page and passes /api, /v1, /mcp and /in to it.
import { spawn } from "node:child_process";

const port = Number(process.env.PORT ?? 4100);
const run = (command: string, args: string[], env: Record<string, string>) =>
	spawn(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
const children = [
	run(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--watch-path=src/server",
			"--watch-path=src/shared",
			"--watch-preserve-output",
			"src/server/main.ts",
		],
		{
			PORT: String(port + 1000),
			ROUNDHOUSE_PAGE: `http://127.0.0.1:${port}`,
		},
	),
	run("node_modules/.bin/vite", [], { PORT: String(port) }),
];
const stop = () => {
	for (const child of children) child.kill();
};
for (const child of children) child.on("exit", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
