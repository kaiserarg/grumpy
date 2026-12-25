export type * from "./types.ts";

import type { Crosstie } from "./types.ts";

/** Opens the memory of the git repository that `path` is in, worktrees included: they all share one. */
export async function open(_path: string): Promise<Crosstie> {
	throw new Error("Not built yet.");
}
