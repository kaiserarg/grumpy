export type * from "./types.ts";

import { Code } from "./code.ts";
import { Git } from "./git.ts";
import { home, Ledger, projectOf, REF } from "./ledger.ts";
import { Looks } from "./looks.ts";
import { Memory } from "./memory.ts";
import { Search } from "./recall.ts";
import { sqlite } from "./sql.ts";
import type { Crosstie } from "./types.ts";

/**
 * Opens a project's memory: the one that the repository around `path` belongs to, or with `path` null the project
 * that is named. Worktrees and clones of one repository share it. With both, the repository only counts if it is in
 * that project: asking about another one from here must not mix them.
 */
export async function open(path: string | null, { project }: { project?: string } = {}): Promise<Crosstie> {
	let git = path === null ? null : await Git.open(path);
	try {
		if (git && project && (await projectOf(git))?.toLowerCase() !== project.trim().toLowerCase()) {
			git.close();
			git = null;
		}
		const log = await Ledger.open(git, project);
		return new Memory({
			log,
			here: git && new Code(log.repo!.id, git),
			find: Code.find,
			search: new Search(sqlite(":memory:")),
			looks: new Looks(home()),
		});
	} catch (error) {
		git?.close();
		throw error;
	}
}

export { home, projects } from "./ledger.ts";
export { factsNow } from "./pages.ts";
/** Whether anything was ever written down about the repository around this folder. */
export async function isKnown(path: string): Promise<boolean> {
	const git = await Git.open(path);
	try {
		return (await projectOf(git)) !== null || (await git.info(REF)) !== null;
	} finally {
		git.close();
	}
}
