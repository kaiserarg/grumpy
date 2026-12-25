// The code a piece is about, to look at: as it was when the piece was written, and as it is now.

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { Git } from "./git.ts";
import type { Ties } from "./ties.ts";
import type { Piece, Tie, TiedCode } from "./types.ts";

/** Enough to see what changed. Whole files can be long. */
const LINES = 400;
/** Commits to go through for the one that had the code as the piece saw it. */
const COMMITS = 200;

export async function codeOf(git: Git, ties: Ties, piece: Piece, at?: string): Promise<TiedCode[]> {
	const from = piece.at || undefined;
	const stands = await ties.check(
		piece.ties.map((tie) => (from ? { tie, from } : { tie })),
		at,
	);
	return Promise.all(
		piece.ties.map(async (tie, i): Promise<TiedCode> => {
			const { state, path = tie.path, symbol = tie.symbol, lines } = stands[i]!;
			const now = state === "gone" ? null : await cut(git, ties, { path, symbol, lines }, at);
			if (state === "same" || state === "moved") return { tie, path, was: now, now };
			const commit = await seenAt(git, ties, tie, from);
			return { tie, path, was: commit ? await cut(git, ties, tie, commit) : null, now };
		}),
	);
}

/** A piece is often written before its code is committed, so the commit it names may not have that code yet. */
async function seenAt(git: Git, ties: Ties, tie: Tie, from?: string): Promise<string | null> {
	const has = async (commit: string) => {
		const file = await git.info(`${commit}:${tie.path}`);
		return file?.type === "blob" && (await ties.has(tie, file.oid));
	};
	if (from && (await has(from))) return from;
	const list = await git.run(["rev-list", "--all", `--max-count=${COMMITS}`, "--", tie.path]);
	for (const commit of list.split("\n")) if (commit && (await has(commit))) return commit;
	return null;
}

async function cut(
	git: Git,
	ties: Ties,
	{ path, symbol, lines }: Partial<Pick<Tie, "symbol" | "lines">> & { path: string },
	at?: string,
): Promise<string | null> {
	const data = at ? (await git.read(`${at}:${path}`))?.data : onDisk(git.root, path);
	if (!data || data.subarray(0, 8000).includes(0)) return null;
	const range =
		lines ?? (symbol && (await ties.symbols(path, at)).find(({ name }) => name === symbol)?.lines);
	if (symbol && !range) return null;
	const all = data.toString("utf8").replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
	const [first, last] = range ? [range[0] - 1, range[1]] : [0, all.length];
	return all.slice(first, Math.min(last, first + LINES)).join("\n");
}

/** A path can come from someone else's log, so a link must not lead out of the repository. */
function onDisk(root: string, path: string): Buffer | null {
	try {
		const top = realpathSync(root);
		const folder = realpathSync(dirname(join(top, path)));
		if (folder !== top && !folder.startsWith(top + sep)) return null;
		const file = join(top, path);
		return lstatSync(file).isFile() ? readFileSync(file) : null;
	} catch {
		return null;
	}
}
