import { link, mkdir, open, readdir, readFile, stat, unlink } from "node:fs/promises";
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

/**
 * One file per operation in `folder`, readable only by the user that runs this. `data` must be plain JSON:
 * bytes go in as base64, and numbers that JavaScript can't hold as text.
 */
export function restorePointsIn(folder: string): RestorePoints {
	const fileOf = (operationId: string) => {
		if (!isSafeId(operationId)) throw new Error("That isn't an operation's id");
		return join(folder, `${operationId}.json`);
	};
	return {
		save: async (operationId, kind, data) => {
			const file = fileOf(operationId);
			try {
				await writeOnce(file, JSON.stringify({ v: 1, kind, data }));
			} catch (error) {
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
