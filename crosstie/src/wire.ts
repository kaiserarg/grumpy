// What a computer and the cloud say to each other.

import { z } from "zod";

export const SyncAsked = z.object({
	/** The project's name there. */
	project: z.string().min(1).max(80),
	/** What of it the asker has: everything up to this number, as long as the epoch is the same. */
	epoch: z.number().int(),
	seq: z.number().int().min(0),
	lines: z.array(z.string()).max(1000),
	repos: z.array(z.object({ id: z.string().min(1).max(1000), name: z.string().min(1).max(200) })).max(200),
	/** Keep the lines only if nobody settled this subject after event number `since`. */
	settles: z.object({ slot: z.string().min(1).max(200), since: z.number().int().min(0) }).optional(),
});
export const News = z.object({
	/** False when `settles` said not to keep the lines. */
	kept: z.boolean(),
	epoch: z.number().int(),
	seq: z.number().int(),
	lines: z.array(z.string()),
	repos: z.array(z.object({ id: z.string(), name: z.string() })),
	more: z.boolean(),
});

export type SyncAsked = z.infer<typeof SyncAsked>;
export type News = z.infer<typeof News>;
export const There = z.array(z.object({ name: z.string(), pieces: z.number() }));
