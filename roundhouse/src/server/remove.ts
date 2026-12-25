import { rm } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

/**
 * Removes a folder that a command may have worked in. One that was just killed can still write for a moment,
 * and then the folder isn't empty when it is its turn. The option `maxRetries` tries only that last step again.
 */
export async function removeFolder(path: string) {
	for (let tries = 1; ; tries++) {
		try {
			return await rm(path, { recursive: true, force: true });
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (tries === 40 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(code ?? "")) throw error;
			await wait(50);
		}
	}
}
