import { z } from "zod";

/** Programs that keep session logs on this machine. */
export const LogSource = z.enum(["claude-code", "codex"]);
export type LogSource = z.infer<typeof LogSource>;
/** True: read its logs. A person decides this once; until then nothing is read. */
export const LogChoice = z.partialRecord(LogSource, z.boolean());
export type LogChoice = z.infer<typeof LogChoice>;

export type LogState = {
	source: LogSource;
	/** Null: not asked yet. */
	on: boolean | null;
	/** Where its logs are. */
	folder: string;
	/** Whether there is anything to read. */
	found: boolean;
	/** Rows in the ledger that came from it. */
	requests: number;
	/** Bytes of new log being read right now, and how many there are. */
	reading: { done: number; total: number } | null;
	readAt: string | null;
	problem: string | null;
};

/** The program itself, too: null when it can work on tasks, else what is missing. */
export type Tool = LogState & { missing: string | null };
