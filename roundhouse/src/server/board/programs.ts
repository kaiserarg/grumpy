// Programs that a repository's own settings name for git. Hooks, fsmonitor, textconv and signature programs are off
// in every git the hub starts. These can't be: git-crypt without its filter would commit secrets in the clear.
// They come with the folder, not with a clone, so a folder from an archive or a colleague can bring them along.
import type { Named } from "../../shared/board.ts";
import { git } from "./git.ts";

const runs =
	/^(filter\..+\.(clean|smudge|process)|merge\..+\.driver|core\.(sshcommand|gitproxy|askpass|alternaterefscommand)|remote\..+\.(uploadpack|receivepack|vcs))$/i;
/** Git LFS writes these itself, and git finds that program by PATH. */
const usual = /^git-lfs (clean|smudge|filter-process)( --skip)?( -- %f)?$/;

/** What the person's own settings name is theirs, and not in the list. */
export async function programsIn(path: string): Promise<Named[]> {
	const words = (await git(["config", "--list", "--includes", "--show-scope", "-z"], { in: path })).split(
		"\0",
	);
	const found: Named[] = [];
	for (let at = 0; at + 1 < words.length; at += 2) {
		if (words[at] !== "local" && words[at] !== "worktree") continue;
		const [name = "", ...rest] = words[at + 1]!.split("\n");
		const value = rest.join("\n");
		const helper = /^credential\.(.+\.)?helper$/i.test(name) && /[!/\s]/.test(value);
		// "ext::sh -c ..." is an address that is a command.
		const address = /^remote\..+\.(push)?url$/i.test(name) && /^[\w-]+::/.test(value);
		if ((runs.test(name) && value && !usual.test(value)) || helper || address)
			found.push({ name, value: value.slice(0, 500) });
	}
	return found;
}
