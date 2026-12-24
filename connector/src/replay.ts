import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Seen } from "../../src/gate/envelope.ts";
import { writeOwn } from "./keys.ts";

/**
 * Remembers on disk what was already handled, so that nothing works twice, not even after a restart.
 * Every answer of "this is new" is saved before it is given.
 */
export type Replay = {
	/** The highest `seq` seen from the service, for `Hello`. */
	lastSeq: () => number;
	/** For `open`. */
	seen: Seen;
	/** The number for the next message to the service. No number is ever given twice. */
	nextSeq: () => Promise<number>;
	/** Whether an approval is used for the first time. Kept until it has expired. */
	useNonce: (approval: { nonce: string; expiresAt: number }, now: number) => Promise<boolean>;
};

const NAME = "replay.json";
/** How many ids are kept. `seq` already refuses old messages, so this is a second lock. */
const IDS = 1000;
/** Numbers are reserved on disk this many at a time. A restart skips the rest of them. */
const RESERVE = 100;

const stored = z.object({
	v: z.literal(1),
	seq: z.number().int().min(0),
	ids: z.array(z.string()),
	reserved: z.number().int().min(0),
	nonces: z.array(z.tuple([z.string(), z.number().int()])),
});
type State = z.output<typeof stored>;

/** Starts the record, when enrolling. */
export const newReplay = (folder: string) =>
	writeOwn(
		folder,
		NAME,
		JSON.stringify({ v: 1, seq: 0, ids: [], reserved: 0, nonces: [] } satisfies State),
	);

/**
 * Opens the record. Without a readable one it throws: starting again from nothing would let old messages
 * through. Only one process may use a folder's record.
 */
export async function openReplay(folder: string): Promise<Replay> {
	const text = await readFile(join(folder, NAME), "utf8").catch(() => null);
	let state: State;
	try {
		state = stored.parse(JSON.parse(text ?? ""));
	} catch {
		throw new Error(
			`${join(folder, NAME)} is missing or damaged, so old messages can't be told from new ones. Enroll this server again.`,
		);
	}
	let sent = state.reserved;

	// One at a time, so that two copies of a message can't both be the first.
	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>) => {
		const result = last.then(work);
		last = result.catch(() => {});
		return result;
	};
	const save = async (next: State) => {
		await writeOwn(folder, NAME, JSON.stringify(next));
		state = next;
	};

	return {
		lastSeq: () => state.seq,
		seen: ({ id, seq }) =>
			inTurn(async () => {
				if (seq <= state.seq || state.ids.includes(id)) return false;
				await save({ ...state, seq, ids: [...state.ids, id].slice(-IDS) });
				return true;
			}),
		nextSeq: () =>
			inTurn(async () => {
				if (sent >= state.reserved) await save({ ...state, reserved: sent + RESERVE });
				return ++sent;
			}),
		useNonce: ({ nonce, expiresAt }, now) =>
			inTurn(async () => {
				if (now > expiresAt || state.nonces.some(([used]) => used === nonce)) return false;
				// An hour longer than needed, in case this server's clock is set back.
				const kept = state.nonces.filter(([, until]) => until + 60 * 60 * 1000 >= now);
				await save({ ...state, nonces: [...kept, [nonce, expiresAt]] });
				return true;
			}),
	};
}
