import { mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Answer, Plan, ToServer } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import type { Signed } from "../../src/gate/sign.ts";
import { isSafeId, syncFolder } from "./restore.ts";

export type Ask = Extract<ToServer, { type: "ask" }>;

/** `table` is canonical text of the database, schema and name. */
export type Unasked = { table: string; rows: number; at: number };

/** What this server knows of one operation. */
export type Entry = {
	v: 1;
	operationId: string;
	/** The service's signed message, for the helper to check again. Null once the operation is over. */
	ask: Signed<Ask> | null;
	/** Kept for judging an undo. Without a file's new content once the operation is over. */
	operation: Operation;
	/** Of the operation as it was asked, to tell a repeat from a second one with the same id. */
	operationHash: string;
	/**
	 * waiting: for a person. started: written down before anything changes. answered: over, whatever came
	 * of it.
	 */
	state: "waiting" | "started" | "answered";
	plan: Plan | null;
	planHash: string | null;
	/** Nonce of the approval it started with. */
	nonce: string | null;
	answer: Answer | null;
	answerId: string | null;
	/** Set when a rule let it change rows without asking anybody. Rules limit how many an hour. */
	unasked?: Unasked;
	/** The service has the answer. */
	received: boolean;
	updatedAt: number;
};

/** How long an operation can be undone, and how long its repeats are recognized. */
export const KEEP_FOR = 30 * 24 * 60 * 60 * 1000;

/** The service gives up on an approval after a day. This server's memory of it lasts a little longer. */
const WAIT_FOR = 2 * 24 * 60 * 60 * 1000;

const parse = (text: string) => JSON.parse(text) as Entry;

/** One entry straight from the disk, for the commands. `folder` is `journal` in the state folder. */
export async function readEntry(folder: string, operationId: string): Promise<Entry | null> {
	if (!isSafeId(operationId)) return null;
	try {
		return parse(await readFile(join(folder, `${operationId}.json`), "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

/**
 * The record that keeps a change from running twice: a file per operation, replaced as a whole and synced
 * before `save` returns. Everything is in memory too, and nobody else may write to the folder.
 */
export class Journal {
	#folder: string;
	#entries = new Map<string, Entry>();

	private constructor(folder: string) {
		this.#folder = folder;
	}

	static async open(folder: string) {
		await mkdir(folder, { recursive: true, mode: 0o700 });
		const journal = new Journal(folder);
		for (const name of await readdir(folder)) {
			// Left by a write that a crash cut off. The entry itself is still as it was.
			if (name.endsWith(".tmp")) await unlink(join(folder, name));
			if (!name.endsWith(".json")) continue;
			// One that can't be read stops the start: guessing could run something twice.
			const entry = parse(await readFile(join(folder, name), "utf8"));
			journal.#entries.set(entry.operationId, entry);
		}
		return journal;
	}

	get(operationId: string) {
		return this.#entries.get(operationId) ?? null;
	}

	all() {
		return [...this.#entries.values()];
	}

	/** Only in memory, for when the disk is full. */
	remember(entry: Entry) {
		this.#entries.set(entry.operationId, entry);
	}

	/** `onDisk` is for what may be held in memory but not kept, such as what a look found. */
	async save(entry: Entry, onDisk = entry) {
		if (!isSafeId(entry.operationId)) throw new Error("That isn't an operation's id");
		const file = join(this.#folder, `${entry.operationId}.json`);
		const temporary = `${file}.${crypto.randomUUID()}.tmp`;
		try {
			const handle = await open(temporary, "wx", 0o600);
			try {
				await handle.writeFile(JSON.stringify(onDisk));
				await handle.sync();
			} finally {
				await handle.close();
			}
			await rename(temporary, file);
		} catch (error) {
			await unlink(temporary).catch(() => {});
			throw error;
		}
		// The new file is in place from here on, so memory follows even if the sync below fails.
		this.#entries.set(entry.operationId, entry);
		await syncFolder(this.#folder);
	}

	/** Forgets what is over and too old to undo, and what nobody approved in time. */
	async prune(now: number) {
		for (const entry of this.all()) {
			if (entry.state === "started") continue;
			const keep = entry.state === "waiting" ? WAIT_FOR : KEEP_FOR;
			if (entry.updatedAt > now - keep) continue;
			await unlink(join(this.#folder, `${entry.operationId}.json`));
			this.#entries.delete(entry.operationId);
		}
	}
}
