// What every piece is worth on a commit: asks git and the code for the facts, and decide.ts what follows.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Commits, type Touch } from "./commits.ts";
import { decide, type Facts, type Place, type TieFact, tieKey, tieName } from "./decide.ts";
import type { Git } from "./git.ts";
import { History, type Landing } from "./history.ts";
import { traces } from "./reflog.ts";
import type { How } from "./ties.ts";
import type { Event, Standing, Tie } from "./types.ts";

export { decide } from "./decide.ts";

/** What standing needs from ties.ts. */
export type TieReader = {
	/** `at` left out: the files as they are on disk. `from`: the commit the tie was made on. */
	check(
		items: { tie: Tie; from?: string }[],
		at?: string,
		how?: How,
	): Promise<{ state: TieFact["state"]; path?: string; symbol?: string }[]>;
	/** Starts to look at what is on disk, to give to the check that comes right after. */
	look?(): NonNullable<How["looked"]>;
	/** Is the tied code in this version of the file? */
	has(tie: Tie, blob: string): Promise<boolean>;
};

export type Standings = {
	/** Every piece as it stands on a commit, or on HEAD with the files as they are on disk. */
	at(events: readonly Event[], commit?: string): Promise<Standing[]>;
	/** What git and the code say about the events, for decide(). */
	facts(events: readonly Event[], commit?: string): Promise<Facts>;
	/** Every commit in the history of this one, itself included. */
	ancestors(commit?: string): Promise<Set<string>>;
	/** The files that each of the last commits changed, merges left out. */
	changes(most: number, commit?: string): Promise<string[][]>;
	close(): void;
};

/** Histories to keep, counted in commits: someone who goes back and forth in time must not wait for each step. */
const KEEP = 200_000;
/** Work that is committed later is nearly always in one of the next commits to that file. */
const NEXT = 50;

export function openStanding(git: Git, ties: TieReader): Standings {
	const commits = new Commits(git);
	const histories = new Map<string, History>();
	let last: Promise<unknown> = Promise.resolve();

	/** One at a time: a history grows as it is asked about more commits. */
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const mine = last.then(work, work);
		last = mine.catch(() => {});
		return mine;
	};

	const read = async (commit?: string) => {
		const found = await git.info(`${commit ?? "HEAD"}^{commit}`);
		if (!found && commit !== undefined) throw new Error(`There is no commit "${commit}" in this repository.`);
		const here = found?.oid ?? null;
		// Fetching more of a shallow clone changes what comes before a commit.
		const shallow = statSync(join(git.common, "shallow"), { throwIfNoEntry: false });
		const isShallow = shallow !== undefined && shallow.size > 0;
		const key = `${here} ${isShallow ? shallow.mtimeMs : ""}`;
		const history =
			histories.get(key) ??
			(await History.read(git, commits, commits.graph(changing(git, shallow)), here, isShallow));
		histories.delete(key);
		histories.set(key, history);
		let held = 0;
		for (const [old, { size }] of [...histories].reverse()) {
			held += size;
			if (held > KEEP && old !== key) histories.delete(old);
		}
		return history;
	};

	const facts = (events: readonly Event[], commit?: string) =>
		inTurn(async () => {
			// Git can look at the files while we look at the history.
			const tied = events.some((event) => "ties" in event && event.ties.length > 0);
			const looked = commit === undefined && tied ? ties.look?.() : undefined;
			const history = await read(commit);
			return gather(git, ties, commits, history, events, commit === undefined, looked);
		});
	return {
		facts,
		at: async (events, commit) => decide(events, await facts(events, commit)),
		ancestors: (commit) => inTurn(async () => (await read(commit)).ancestors()),
		changes: (most, commit) => inTurn(async () => (await read(commit)).changes(most)),
		close: () => commits.close(),
	};
}

/** Something to tell states of a repository apart where what comes before a commit can change, or nothing. */
function changing(git: Git, shallow: { size: number; mtimeMs: number } | undefined): string {
	if (shallow?.size) return `shallow ${shallow.mtimeMs}`;
	const replaced = join(git.common, "refs", "replace");
	const packed = join(git.common, "packed-refs");
	const some =
		existsSync(replaced) ||
		existsSync(join(git.common, "info", "grafts")) ||
		existsSync(join(git.common, "reftable")) ||
		(existsSync(packed) && readFileSync(packed, "latin1").includes(" refs/replace/"));
	return some ? "replaced" : "";
}

async function gather(
	git: Git,
	ties: TieReader,
	commits: Commits,
	history: History,
	events: readonly Event[],
	onDisk: boolean,
	looked: How["looked"],
): Promise<Facts> {
	const wanted = new Set<string>();
	const landings: Landing[] = [];
	const tied = new Map<string, { tie: Tie; at: string; repo?: string }>();
	const premises = new Set<string>();
	for (const event of events) {
		if (event.t === "landed" && event.by.trust !== "outside") landings.push(event);
		if (event.t !== "piece" && event.t !== "confirm" && event.t !== "refute") continue;
		if (event.at) wanted.add(event.at);
		if (event.t === "refute") continue;
		for (const tie of event.ties) tied.set(tieKey(tie, event), { tie, at: event.at, repo: event.repo });
		if (event.t === "piece") for (const id of event.from) premises.add(id);
	}
	const places = await history.places(wanted, landings, () => traces(git, commits));
	const touched = new Map<string, (Touch & { position: number })[]>();
	/** The commits here that changed a file, newest first. */
	const touches = (path: string) => {
		let list = touched.get(path);
		if (!list) {
			list = commits
				.touches(path)
				.flatMap((touch) => {
					const position = history.position(touch.commit);
					return position === undefined ? [] : [{ ...touch, position }];
				})
				.sort((a, b) => a.position - b.position);
			touched.set(path, list);
		}
		return list;
	};

	const items = [...tied.values()];
	const checked = await ties.check(
		items.map(({ tie, at }) => (at ? { tie, from: at } : { tie })),
		onDisk ? undefined : (history.here ?? undefined),
		{ follow, ...(looked && { looked }) },
	);

	const undone = history.undone();
	/** By file, the changes that were taken back. A manifest has thousands of others. */
	const reverted = new Map<string, Touch[]>();
	const facts = new Map<string, TieFact>();
	const stale: { key: string; tie: Tie; at: string; path?: string }[] = [];
	items.forEach(({ tie, at, repo }, i) => {
		const { state, path, symbol } = checked[i]!;
		const away = path !== undefined && (path !== tie.path || (symbol ?? tie.symbol) !== tie.symbol);
		const now =
			away && (state === "same" || state === "moved") ? tieName({ ...tie, path, symbol }) : undefined;
		const key = tieKey(tie, { at, repo });
		const isHere = at === "" || places.get(at)?.is === "here";
		if (state === "changed" || state === "gone") stale.push({ key, tie, at, path });
		else if (isHere) {
			if (now) facts.set(key, { state, now });
			return;
		}
		const newest = touches(tie.path)[0]?.commit;
		facts.set(key, { state, ...(now && { now }), ...(newest && { changed: { commit: newest, on: "" } }) });
	});

	const edited = onDisk && stale.length > 0 && premises.size > 0 ? await editedFiles(git) : new Set();
	// All at once: each one waits for git a few times, and git answers a full queue as fast as one question.
	const examine = async ({ key, tie, at, path }: (typeof stale)[number]) => {
		const fact = facts.get(key)!;
		if (edited.has(tie.path) && history.here) {
			fact.changed = { commit: history.here, on: changedOn(join(git.root, tie.path)) };
		}
		const place = at === "" ? undefined : places.get(at);
		const back = await cameWithReverted(tie, place);
		if (back) fact.undone = back;
		else if (!path || path === tie.path) fact.never = await neverCame(tie, at, place, fact.state);
	};
	await Promise.all(stale.map(examine));
	return { places, ties: facts, isAncestor: (a, b) => history.isAncestor(a, b) };

	/** Goes from the commit that took a file away to the name it got there, until there is a file with that name. */
	async function follow(paths: string[]): Promise<Map<string, string>> {
		const now = new Map(paths.map((path) => [path, path]));
		const seen = new Map(paths.map((path) => [path, new Set([path])]));
		let moving = paths;
		while (moving.length > 0) {
			const left = new Map<string, string>();
			for (const path of moving) {
				const last = touches(now.get(path)!)[0];
				if (last && last.new === null) left.set(path, last.commit);
			}
			const renamed = await commits.renamed([...left.values()], (commit) => history.parent(commit));
			moving = [...left].flatMap(([path, commit]) => {
				const next = renamed.get(commit)?.get(now.get(path)!);
				if (!next || seen.get(path)!.has(next)) return [];
				seen.get(path)!.add(next);
				now.set(path, next);
				return [path];
			});
		}
		return now;
	}

	async function cameWithReverted(tie: Tie, place: Place | undefined): Promise<TieFact["undone"]> {
		const back = reverted.get(tie.path) ?? touches(tie.path).filter(({ commit }) => undone.has(commit));
		reverted.set(tie.path, back);
		for (const { commit, old, new: now } of back) {
			const by = undone.get(commit)!;
			if (!now) continue;
			// Whoever wrote this after the revert was looking at other code.
			if (place?.is === "here" && (by === place.commit || history.isAncestor(by, place.commit))) continue;
			if ((await ties.has(tie, now)) && !(old && (await ties.has(tie, old)))) return { commit, by };
		}
	}

	/** Was this written about work that wasn't committed, and that went to another branch or nowhere? */
	async function neverCame(tie: Tie, at: string, place: Place | undefined, state: TieFact["state"]) {
		if (!history.here) return false;
		// Still at it: the work goes on.
		if (onDisk && (at === history.here || at === "")) return false;
		if (place?.is !== "here" && at !== "") return false;
		// A file that git doesn't follow leaves no trace. All we know is that it changed.
		if (state === "changed" && !(await git.info(`${history.here}:${tie.path}`))) return false;
		if (at !== "") {
			if (!(await git.info(at))) return false;
			const then = await git.info(`${at}:${tie.path}`);
			if (then?.type === "blob" && (await ties.has(tie, then.oid))) return false;
		}
		const from = place?.is === "here" ? history.position(place.commit)! : Number.POSITIVE_INFINITY;
		const next = touches(tie.path).filter((touch) => touch.position <= from);
		for (const { new: blob } of next.slice(-NEXT)) if (blob && (await ties.has(tie, blob))) return false;
		return next.length <= NEXT;
	}
}

/** Files that differ from HEAD. */
async function editedFiles(git: Git): Promise<Set<string>> {
	const status = await git.run([
		"status",
		"--porcelain=v1",
		"-z",
		"--no-renames",
		"--untracked-files=all",
		// Git would run itself inside each submodule, with the settings it finds there. Those may be planted.
		"--ignore-submodules=all",
	]);
	return new Set(status.split("\0").flatMap((entry) => (entry.length > 3 ? [entry.slice(3)] : [])));
}
/** For a file that was deleted, its folder knows when. */
function changedOn(path: string): string {
	for (let at = path; ; at = dirname(at)) {
		const found = statSync(at, { throwIfNoEntry: false });
		if (found) return found.mtime.toISOString();
		if (dirname(at) === at) return "";
	}
}
