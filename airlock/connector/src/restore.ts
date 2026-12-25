import { link, mkdir, open, readdir, readFile, stat, statfs, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Kind } from "../../src/gate/operations.ts";
import { Refusal, type RestorePoints } from "./executor.ts";

/** Ids come from the service, so they are checked before they become part of a file's name. */
export const isSafeId = (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** Makes sure that a new name in a folder survives a power cut. */
export async function syncFolder(folder: string) {
	const handle = await open(folder, "r");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/** What must stay free on the disk, in bytes, and on a small disk a twentieth of it. */
const KEEP_FREE = 512 * 1024 * 1024;
/** Always saved, so that a container can still be stopped when it is what fills the disk. */
const TINY = 4096;

export type Disk = { free: number; size: number };
const diskOf = async (folder: string): Promise<Disk> => {
	const { bavail, blocks, bsize } = await statfs(folder);
	return { free: bavail * bsize, size: blocks * bsize };
};

/**
 * One file per operation in `folder`, readable only by the user that runs this. `data` must be plain JSON:
 * bytes go in as base64, and numbers that JavaScript can't hold as text.
 *
 * Refuses to save when little would be left on the disk. Restore points stay for a month, so an agent that
 * changes things all day could otherwise fill it, and everything else on the server would stop.
 */
export function restorePointsIn(
	folder: string,
	disk: (folder: string) => Promise<Disk> = diskOf,
): RestorePoints {
	const fileOf = (operationId: string) => {
		if (!isSafeId(operationId)) throw new Error("That isn't an operation's id");
		return join(folder, `${operationId}.json`);
	};
	return {
		save: async (operationId, kind, data) => {
			const file = fileOf(operationId);
			const text = JSON.stringify({ v: 1, kind, data });
			try {
				await mkdir(folder, { recursive: true, mode: 0o700 });
				const bytes = Buffer.byteLength(text);
				const { free, size } = await disk(folder);
				if (bytes > TINY && free - bytes < Math.min(KEEP_FREE, size / 20)) {
					throw new Refusal("The disk is almost full, so nothing was changed");
				}
				await writeOnce(file, text);
			} catch (error) {
				if (error instanceof Refusal) throw error;
				// Every executor saves before it changes anything, so this means that nothing happened.
				const why = (error as NodeJS.ErrnoException).code === "ENOSPC" ? "The disk is full" : "";
				throw new Refusal(`${why || "The restore point can't be saved"}, so nothing was changed`);
			}
		},
		load: async (operationId) => {
			let text: string;
			try {
				text = await readFile(fileOf(operationId), "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
				throw error;
			}
			const { kind, data } = JSON.parse(text) as { kind: Kind; data: unknown };
			return { kind, data };
		},
	};
}

/** Whole and on disk, or not at all. Never replaces a file, so a restore point can't be lost to a later one. */
async function writeOnce(file: string, text: string) {
	await mkdir(dirname(file), { recursive: true, mode: 0o700 });
	const temporary = `${file}.${crypto.randomUUID()}.tmp`;
	try {
		const handle = await open(temporary, "wx", 0o600);
		try {
			await handle.writeFile(text);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await link(temporary, file);
	} finally {
		await unlink(temporary).catch(() => {});
	}
	await syncFolder(dirname(file));
}

/** Deletes restore points from before a time. Their operations can't be undone any more. */
export async function pruneRestorePoints(folder: string, before: number) {
	for (const name of await readdir(folder).catch(() => [])) {
		const file = join(folder, name);
		if ((await stat(file)).mtimeMs < before) await unlink(file);
	}
}
