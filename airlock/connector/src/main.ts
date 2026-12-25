import { unlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { policyHash } from "../../src/gate/evaluate.ts";
import type { ServerInfo } from "../../src/gate/messages.ts";
import { Connection, type Waits } from "./connection.ts";
import { Dispatch, type Work } from "./dispatch.ts";
import { Journal, KEEP_FOR } from "./journal.ts";
import { loadKeys } from "./keys.ts";
import { approvedLocally, type Folders, isPaused } from "./local.ts";
import { executors, type Runner, runnerFor } from "./registry.ts";
import { openReplay } from "./replay.ts";
import { pruneRestorePoints, restorePointsIn } from "./restore.ts";
import { readPolicy, readSettings } from "./settings.ts";

export const VERSION = "0.1.0";

export type ConnectorOptions = {
	folders: Folders;
	/** Passes files and containers to the root helper. Null means that this server can't do those. */
	helper: Runner<Work> | null;
	/** Does the rest. Only tests give another one. */
	local?: Runner<Work>;
	/** The user whose files count as the owner's. Root, except when trying it out. */
	trust?: number;
	log?: (line: string) => void;
	waits?: Partial<Waits>;
};

/** Runs until `stop`. Throws when this server isn't enrolled, or something else is wrong from the start. */
export async function startConnector({
	folders,
	helper,
	local = runnerFor(executors),
	trust = 0,
	log = console.log,
	waits,
}: ConnectorOptions) {
	const settings = await readSettings(folders.config);
	const { stateFolder, serverId, service, workspaceKey } = settings;
	const unlock = await lockFolder(stateFolder);
	try {
		const keys = await loadKeys(stateFolder);
		const replay = await openReplay(stateFolder);
		const journal = await Journal.open(join(stateFolder, "journal"));
		const restoreFolder = join(stateFolder, "restore");

		let connection: Connection | null = null;
		const dispatch = await Dispatch.open({
			settings: () => readSettings(folders.config),
			policy: () => readPolicy(folders.config),
			paused: async () => isPaused(folders),
			localApproval: (operationId, planHash, now) =>
				approvedLocally(folders, { operationId, planHash, now }, trust),
			journal,
			restorePoints: restorePointsIn(restoreFolder),
			local,
			helper,
			now: Date.now,
			onAnswer: (answer) => connection?.answer(answer),
			log,
		});
		let lastProblem: string | null = null;
		const about = async (): Promise<ServerInfo> => {
			const [now, { policy, problem }] = await Promise.all([
				readSettings(folders.config),
				readPolicy(folders.config),
			]);
			if (problem && problem !== lastProblem) {
				log(`Nothing is allowed until this is mended: ${problem}`);
			}
			lastProblem = problem;
			return {
				hostname: hostname().slice(0, 255),
				version: VERSION,
				policyHash: await policyHash(policy),
				policy,
				databases: Object.keys(now.databases),
				devices: now.devices.map(({ key }) => key),
				paused: isPaused(folders),
			};
		};
		connection = new Connection({
			service,
			serverId,
			workspaceKey,
			keys,
			replay,
			about,
			unanswered: () => dispatch.unanswered(),
			// Not awaited: a slow query must not hold up everything else.
			onMessage: (message) => void dispatch.receive(message),
			log,
			waits,
		});
		connection.start();

		let checking = false;
		const local1s = setInterval(async () => {
			if (checking) return;
			checking = true;
			await dispatch.checkLocalApprovals().catch((error: Error) => log(error.message));
			checking = false;
		}, 1000);
		const prune = async () => {
			await journal.prune(Date.now());
			await pruneRestorePoints(restoreFolder, Date.now() - KEEP_FOR);
		};
		await prune();
		const daily = setInterval(
			() => prune().catch((error: Error) => log(error.message)),
			24 * 60 * 60 * 1000,
		);
		return {
			get connected() {
				return connection.connected;
			},
			stop: async () => {
				clearInterval(local1s);
				clearInterval(daily);
				connection.stop();
				await unlock();
			},
		};
	} catch (error) {
		await unlock();
		throw error;
	}
}

/**
 * Makes sure that one process at a time uses the folder: two would run things twice. The system drops a
 * socket when its process dies, whatever way, so a crash never leaves a lock behind.
 */
export async function lockFolder(folder: string): Promise<() => Promise<void>> {
	const path = join(folder, "lock.sock");
	const listen = () =>
		new Promise<() => Promise<void>>((resolve, reject) => {
			const server = createServer((socket) => socket.destroy());
			server.once("error", reject);
			server.listen(path, () => {
				server.unref();
				resolve(() => new Promise((done) => server.close(() => done())));
			});
		});
	try {
		return await listen();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
	}
	const alive = await new Promise<boolean>((resolve) => {
		const socket = createConnection(path, () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
	if (alive) throw new Error(`Another connector is already running on ${folder}`);
	await unlink(path).catch(() => {});
	return listen();
}
