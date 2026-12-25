import { execFile, type SpawnOptions, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";

/**
 * Everything of the real path on one machine: the built app, a throwaway Postgres, and a connector
 * enrolled with it. `pnpm try` and `pnpm test:path` both start it. Nothing is shared with another stage:
 * the ports, the app's database, the container and the connector's folders are all its own.
 */
const root = new URL("../..", import.meta.url).pathname;
const run = promisify(execFile);
const PASSWORD = "correct horse battery";

/** What is in the folder that agents may look into. The bug in the log is why 37 orders are stuck. */
const SITE = {
	"shop.conf": "# The shop\nport = 8080\nworkers = 2\npayment_timeout = 1\n",
	"shop.log": `${[
		"2026-12-24 09:58:01 INFO  started on port 8080",
		"2026-12-24 09:58:44 ERROR payment for order 1: no answer in 1 s, gave up",
		"2026-12-24 09:58:44 ERROR order 1 was paid at the bank, but stays 'pending' here",
		"2026-12-24 09:59:10 WARN  37 orders are 'pending' though the bank has the money",
	].join("\n")}\n`,
};

type Cleanup = () => unknown;
export type Stage = Awaited<ReturnType<typeof startStage>>;

export async function startStage({
	port,
	say = () => {},
	signal,
}: {
	port?: number;
	say?: (step: string) => void;
	/** Stops the stage, also while it is still starting. */
	signal?: AbortSignal;
} = {}) {
	const folder = mkdtempSync(join(tmpdir(), "airlock-try-"));
	const cleanups: Cleanup[] = [() => rmSync(folder, { recursive: true, force: true })];
	const tidy = async (cleanup: Cleanup) => {
		try {
			await cleanup();
		} catch (error) {
			console.error("Couldn't clean up:", error);
		}
	};
	let stopped: Promise<void> | undefined;
	const stop = () => {
		stopped ??= (async () => {
			for (const cleanup of cleanups.reverse()) await tidy(cleanup);
		})();
		return stopped;
	};
	/** What to do at the end, or now if the end has come while this was starting. */
	const atEnd = async (cleanup: Cleanup) => {
		if (!stopped) return void cleanups.push(cleanup);
		await tidy(cleanup);
		throw new Fatal("Stopped while starting");
	};
	signal?.addEventListener("abort", stop);
	/** Starts a program that ends with the stage, and keeps what it prints. */
	const start = async (command: string, args: string[], options: SpawnOptions = {}) => {
		const child = spawn(command, args, {
			cwd: root,
			...options,
			stdio: ["ignore", "pipe", "pipe"],
			// A group of its own, so that what it starts in turn, such as the build, ends with it.
			detached: true,
		});
		const kill = (signal: NodeJS.Signals) => {
			if (!child.pid) return;
			try {
				process.kill(-child.pid, signal);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
		};
		let printed = "";
		const keep = (data: Buffer) => {
			printed += data;
		};
		child.stdout?.on("data", keep);
		child.stderr?.on("data", keep);
		const ended = new Promise<void>((resolve) => child.on("close", () => resolve()));
		const end = async () => {
			kill("SIGTERM");
			const force = setTimeout(() => kill("SIGKILL"), 5000);
			await ended;
			clearTimeout(force);
		};
		await atEnd(end);
		return { child, end, printed: () => printed };
	};

	try {
		const appPort = port ?? (await freePort());
		const url = `http://localhost:${appPort}`;

		say("Building and starting the app, and starting a throwaway Postgres");
		const app = await start("node", ["test/browser/serve.mjs"], {
			env: {
				...process.env,
				E2E_PORT: String(appPort),
				E2E_STRIPE_PORT: String(await freePort()),
				E2E_STATE: join(folder, "app"),
			},
		});
		const database = await startPostgres(atEnd);
		await until("the app to answer", 180, async () => {
			if (app.child.exitCode !== null) throw new Fatal(`The app stopped:\n${app.printed()}`);
			return (await fetch(url)).ok;
		});

		say("Making an account and a workspace");
		const email = "you@example.com";
		const api = apiAt(url);
		const { workspaceId } = await api<{ workspaceId: string }>("POST", "/auth/signup", {
			name: "You",
			email,
			password: PASSWORD,
			workspace: "Try-out",
		});
		const gate = <T>(method: string, path: string, body?: object) =>
			api<T>(method, `/workspaces/${workspaceId}/gate${path}`, body);

		say("Enrolling the connector");
		const { server, code } = await gate<{ server: { id: string }; code: string }>(
			"POST",
			"/servers",
			{ name: "web-1" },
		);
		const folders = {
			AIRLOCK_CONFIG: join(folder, "config"),
			AIRLOCK_STATE: join(folder, "state"),
		};
		const connectorEnv = { ...process.env, ...folders };
		/** The command a server's owner would type. */
		const airlock = async (...args: string[]) => {
			const cli = [join(root, "connector/src/cli.ts"), ...args];
			return (await run("node", cli, { cwd: folder, env: connectorEnv })).stdout;
		};
		await airlock("enroll", url, code);
		const settingsFile = join(folders.AIRLOCK_CONFIG, "connector.json");
		const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
		const site = join(folder, "site");
		mkdirSync(site);
		for (const [name, content] of Object.entries(SITE)) writeFileSync(join(site, name), content);
		settings.folders = [site];
		settings.databases = { shop: { readUrl: database.readUrl, writeUrl: database.writeUrl } };
		writeFileSync(settingsFile, JSON.stringify(settings, null, "\t"));

		const startConnector = () =>
			start("node", [join(root, "connector/src/cli.ts"), "run", "--in-process"], {
				cwd: folder,
				env: connectorEnv,
			});
		const isOnline = async () => {
			const { servers } = await gate<{ servers: { online: boolean }[] }>("GET", "/servers");
			return servers[0]?.online === true;
		};
		const connector = await startConnector();
		await until("the connector to be online", 60, async () => {
			if (connector.child.exitCode !== null) {
				throw new Fatal(`The connector stopped:\n${connector.printed()}`);
			}
			return isOnline();
		});

		say("Making an agent's token");
		const { token } = await gate<{ token: string }>("POST", "/agents", {
			name: "Try-out agent",
			serverIds: null,
		});

		/** Another server, with nothing on it yet: its own folders, and the commands an owner types. */
		const bareServer = (name: string) => {
			const env = {
				...process.env,
				AIRLOCK_CONFIG: join(folder, name, "config"),
				AIRLOCK_STATE: join(folder, name, "state"),
			};
			const cli = join(root, "connector/src/cli.ts");
			return {
				airlock: async (...args: string[]) =>
					(await run("node", [cli, ...args], { cwd: folder, env })).stdout,
				start: () => start("node", [cli, "run", "--in-process"], { cwd: folder, env }),
				/** The databases and folders its owner lists in the connector's settings. */
				set(settings: object) {
					const file = join(env.AIRLOCK_CONFIG, "connector.json");
					const old = JSON.parse(readFileSync(file, "utf8"));
					writeFileSync(file, JSON.stringify({ ...old, ...settings }, null, "\t"));
				},
			};
		};

		return {
			url,
			email,
			password: PASSWORD,
			workspaceId,
			serverId: server.id,
			token,
			folder,
			site,
			bareServer,
			gate,
			airlock,
			isOnline,
			connector,
			startConnector,
			/** Asks the shop's database itself, around the connector, to see what is really there. */
			shop: database.query,
			app,
			stop,
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

/** A Postgres nobody else uses, with the shop in it. It is gone when it stops. */
async function startPostgres(atEnd: (cleanup: Cleanup) => Promise<void>) {
	const password = "testbed";
	const { stdout } = await run("docker", [
		...["run", "--detach", "--rm", "--label", "airlock.testbed=true"],
		...["--publish", "127.0.0.1::5432", "--tmpfs", "/var/lib/postgresql/data"],
		...["--env", `POSTGRES_PASSWORD=${password}`, "--env", "POSTGRES_DB=shop"],
		...["--volume", `${join(root, "testbed/shop.sql")}:/docker-entrypoint-initdb.d/shop.sql:ro`],
		...["postgres:17-alpine", "-c", "fsync=off"],
	]);
	const container = stdout.trim();
	await atEnd(() => run("docker", ["rm", "--force", container]));
	const address = (await run("docker", ["port", container, "5432/tcp"])).stdout.trim();
	const as = (user: string, secret: string) => `postgres://${user}:${secret}@${address}/shop`;

	async function query<Row extends pg.QueryResultRow>(sql: string, values: unknown[] = []) {
		const client = new pg.Client({ connectionString: as("postgres", password) });
		await client.connect();
		try {
			return (await client.query<Row>(sql, values)).rows;
		} finally {
			await client.end();
		}
	}
	// It only listens to the outside once shop.sql has run.
	await until("the database", 60, async () => (await query("SELECT 1")).length === 1);
	return {
		readUrl: as("airlock_read", "testbed-read"),
		writeUrl: as("airlock_write", "testbed-write"),
		query,
	};
}

/** Calls the app's API as one signed-in person. */
export function apiAt(url: string) {
	let cookie = "";
	return async <T>(method: string, path: string, body?: object): Promise<T> => {
		const response = await fetch(`${url}/api${path}`, {
			method,
			headers: { cookie, origin: url, ...(body && { "content-type": "application/json" }) },
			body: body && JSON.stringify(body),
		});
		const set = response.headers.get("set-cookie");
		if (set) cookie = set.split(";")[0] ?? "";
		const text = await response.text();
		if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
		return JSON.parse(text) as T;
	};
}

export class Fatal extends Error {}

/** Asks again until the answer is yes. An error counts as no, unless it is `Fatal`. */
export async function until(what: string, seconds: number, check: () => Promise<boolean>) {
	const end = Date.now() + seconds * 1000;
	let last: unknown;
	while (Date.now() < end) {
		try {
			if (await check()) return;
			last = undefined;
		} catch (error) {
			if (error instanceof Fatal) throw error;
			last = error;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`Waited ${seconds} s for ${what}`, { cause: last });
}

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
