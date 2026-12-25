import { existsSync } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { APPROVAL_TIME } from "../../src/gate/messages.ts";
import { syncFolder } from "./restore.ts";

/**
 * What the server's owner decides on the server itself, by a command as root: whether everything is
 * paused, and approvals that a phone isn't enough for. Plain files that only root can make, so the
 * connector's own user can read them and never forge them.
 */
export type Folders = {
	/** Root's. The settings, the policy and the pause. */
	config: string;
	settingsFile: string;
	policyFile: string;
	pausedFile: string;
	/** Root's, so nobody else can swap the folders inside it. */
	state: string;
	/** The connector's own: its key, journal and restore points. */
	connector: string;
	/** The helper's own, closed to the connector. */
	helper: string;
	/** Approvals given on this server. */
	local: string;
	socket: string;
};

/** Where everything is. `AIRLOCK_CONFIG` and `AIRLOCK_STATE` move it, for trying it out. */
export function folders(env: NodeJS.ProcessEnv = process.env): Folders {
	const config = env.AIRLOCK_CONFIG || "/etc/airlock";
	const state = env.AIRLOCK_STATE || "/var/lib/airlock";
	return {
		config,
		settingsFile: join(config, "connector.json"),
		policyFile: join(config, "policy.json"),
		pausedFile: join(config, "paused"),
		state,
		connector: join(state, "connector"),
		helper: join(state, "helper"),
		local: join(state, "local"),
		socket: env.AIRLOCK_STATE ? join(state, "helper.sock") : "/run/airlock/helper.sock",
	};
}

/** Whether `airlock pause` is in force. Asked before every operation. */
export const isPaused = (at: Folders) => existsSync(at.pausedFile);

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
type LocalApproval = { v: 1; operationId: string; planHash: string; expiresAt: number };

/**
 * Writes a file so that it is whole or not there at all, also after a power cut. `owner` is set on the open
 * file: by its path, someone who can write to the folder could put a link to another file there first.
 */
export async function writeWhole(
	file: string,
	text: string,
	mode: number,
	owner?: { uid: number; gid: number },
) {
	const temporary = `${file}.${crypto.randomUUID()}.tmp`;
	try {
		const handle = await open(temporary, "wx", mode);
		try {
			await handle.writeFile(text);
			if (owner) await handle.chown(owner.uid, owner.gid);
			await handle.chmod(mode);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(temporary, file);
	} catch (error) {
		await unlink(temporary).catch(() => {});
		throw error;
	}
	await syncFolder(join(file, ".."));
}

/** Approves one exact plan, here on the server. */
export async function approveLocally(
	at: Folders,
	{ operationId, planHash, now }: { operationId: string; planHash: string; now: number },
) {
	if (!SAFE_ID.test(operationId)) throw new Error("That isn't an operation's id");
	await mkdir(at.local, { recursive: true, mode: 0o755 });
	const approval: LocalApproval = {
		v: 1,
		operationId,
		planHash,
		expiresAt: now + APPROVAL_TIME,
	};
	await writeWhole(join(at.local, `${operationId}.json`), JSON.stringify(approval), 0o644);
}

/**
 * Whether the owner approved exactly this plan on this server, in the last five minutes. Only files that
 * `trust` owns count, in a folder nobody else can write to. That it is used once is up to whoever runs it.
 */
export async function approvedLocally(
	at: Folders,
	{ operationId, planHash, now }: { operationId: string; planHash: string; now: number },
	trust = 0,
) {
	if (!SAFE_ID.test(operationId)) return false;
	const file = join(at.local, `${operationId}.json`);
	try {
		for (const path of [at.state, at.local, file]) {
			const found = await lstat(path);
			if (found.uid !== trust || found.mode & 0o022 || found.isSymbolicLink()) return false;
		}
		const approval = JSON.parse(await readFile(file, "utf8")) as LocalApproval;
		return (
			approval.v === 1 &&
			approval.operationId === operationId &&
			approval.planHash === planHash &&
			now < approval.expiresAt &&
			approval.expiresAt <= now + APPROVAL_TIME
		);
	} catch {
		return false;
	}
}
