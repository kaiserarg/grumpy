// The history of one commit: what is in it, what was reverted, and what came in under another id.

import { type Commits, type Did, type Patch, type Step, stepKey } from "./commits.ts";
import type { Place } from "./decide.ts";
import type { Git } from "./git.ts";
import type { Graph } from "./graph.ts";

/** A squash or a rebase that someone recorded. */
export type Landing = { from: string[]; to: string };

/** Many commits can change just one file, the changelog say. Look this far for one that takes another back. */
const LOOK = 400;
/** Branches to consider when working out what a squash commit was made of. */
const TIPS = 200;
/** Commits to read beyond the oldest one asked about: a roll back to an older state shows only there. */
const BEYOND = 100;

/** Bytes to spend on remembering who is built on whom. */
const MARKS = 50_000_000;

/** What git noted on this machine about work that got another id. */
export type Traces = {
	landings: Landing[];
	/** Where branches were when someone left them. The branches themselves may be gone. */
	tips: string[];
};

export class History {
	readonly here: string | null;
	#git: Git;
	#commits: Commits;
	#graph: Graph;
	#shallow: boolean;
	/** Newest first, and never a parent before its child. */
	#ids: string[] = [];
	#index = new Map<string, number>();
	#parents: number[][] = [];
	/** The line of first parents that a commit is on. On one line, the order says who comes before whom. */
	#line: number[] = [];
	/** Read down to here. */
	#read = 0;
	#did = new Map<string, Did>();
	#patch = new Map<string, Patch>();
	#byPaths = new Map<string, number[]>();
	#byTree = new Map<string, number[]>();
	#byWho = new Map<string, number[]>();
	#byPull = new Map<number, number[]>();
	/** What commits here say they were picked from. */
	#picked = new Map<string, number[]>();
	/** Reverts of something that we haven't come across. */
	#unmet: { at: number; find: () => number | undefined; kept?: string }[] = [];
	/** What reverted a commit. That may have been reverted itself. */
	#undoneBy = new Map<number, Set<number>>();
	#undone = new Map<number, number | null>();
	#again = new Map<number, Set<number>>();
	#studied = new Set<number>();
	#places = new Map<string, Place>();
	#landings = 0;
	#placed = 0;

	private constructor(git: Git, commits: Commits, graph: Graph, here: string | null, shallow: boolean) {
		this.#git = git;
		this.#graph = graph;
		this.#commits = commits;
		this.here = here;
		this.#shallow = shallow;
	}

	static async read(
		git: Git,
		commits: Commits,
		graph: Graph,
		here: string | null,
		shallow: boolean,
	): Promise<History> {
		const history = new History(git, commits, graph, here, shallow);
		if (!here) return history;
		await graph.know([here]);
		const order = graph.history(here);
		const count = order.length;
		const placeOf = new Map(order.map((at, i) => [at, i]));
		history.#ids = order.map((at) => graph.ids[at]!);
		history.#index = new Map(history.#ids.map((id, i) => [id, i]));
		history.#parents = order.map((at) => graph.parents[at]!.map((parent) => placeOf.get(parent)!));
		history.#line = new Array(count).fill(-1);
		for (let i = 0; i < count; i++) {
			if (history.#line[i] === -1) history.#line[i] = i;
			const first = history.#parents[i]![0];
			if (first !== undefined && history.#line[first] === -1) history.#line[first] = history.#line[i]!;
		}
		return history;
	}

	get size() {
		return this.#ids.length;
	}
	has(commit: string) {
		return this.#index.has(commit);
	}
	ancestors(): Set<string> {
		return new Set(this.#ids);
	}
	/** The commit it was built on. */
	parent(commit: string) {
		return this.#parent(commit);
	}
	/** The newest commits that aren't merges, with the files each changed. */
	async changes(most: number): Promise<string[][]> {
		const newest: string[] = [];
		let at = 0;
		for (; at < this.#ids.length && newest.length < most; at++)
			// Where a shallow clone ends, a commit looks as if it added every file.
			if (this.#parents[at]!.length < 2 && !(this.#shallow && !this.#parents[at]!.length))
				newest.push(this.#ids[at]!);
		await this.#commits.did(
			newest.map((commit) => ({ commit })),
			this.#parent,
		);
		return this.#commits.changed(newest);
	}
	/** Higher is older. */
	position(commit: string) {
		return this.#index.get(commit);
	}
	isAncestor(a: string, b: string): boolean {
		const [x, y] = [this.#index.get(a), this.#index.get(b)];
		return x !== undefined && y !== undefined && this.#reaches(y, x);
	}

	/** For a commit, which others it was built on, worked out down to the oldest one that was asked about. */
	#below = new Map<number, { marks: Uint8Array; next: number }>();
	#reaches(from: number, to: number): boolean {
		if (to < from) return false;
		if (this.#line[from] === this.#line[to]) return true;
		let below = this.#below.get(from);
		if (!below) {
			// The marks start at `from`: nothing before it can be below it.
			below = { marks: new Uint8Array(this.#ids.length - from), next: from };
			below.marks[0] = 1;
			if (this.#below.size * this.#ids.length > MARKS) this.#below.clear();
			this.#below.set(from, below);
		}
		const { marks } = below;
		// Parents come after their children, so whoever is before `to` has said all there is to say.
		for (; below.next < to; below.next++)
			if (marks[below.next - from]) for (const parent of this.#parents[below.next]!) marks[parent - from] = 1;
		return marks[to - from] === 1;
	}
	/** Everything in the history of one commit that isn't in the history of the other. */
	#between(commit: number, kept: number): number[] {
		// Usually it is a straight line down.
		const line: number[] = [];
		for (let at = commit; at < kept && this.#parents[at]!.length === 1; at = this.#parents[at]![0]!) {
			line.push(at);
			if (this.#parents[at]![0] === kept) return line;
		}
		const walk = (from: number) => {
			const seen = new Set([from]);
			for (const at of seen) for (const parent of this.#parents[at]!) seen.add(parent);
			return seen;
		};
		const left = walk(kept);
		return [...walk(commit)].filter((at) => !left.has(at));
	}

	#parent = (commit: string): string | null => {
		const first = this.#parents[this.#index.get(commit) ?? -1]?.[0];
		return first === undefined ? (this.#abroad.get(commit)?.[0] ?? null) : this.#ids[first]!;
	};
	#didOf = (at: number) => this.#did.get(this.#ids[at]!);

	/** Reads what each commit did, from the newest down to this one, and what their messages revert. */
	async #readTo(oldest: number) {
		if (oldest < this.#read) return;
		const until = Math.min(this.#ids.length - 1, oldest + BEYOND);
		const range: number[] = [];
		for (let at = this.#read; at <= until; at++) {
			// Where a shallow clone ends, a commit looks as if it added every file.
			if (!(this.#shallow && this.#parents[at]!.length === 0)) range.push(at);
		}
		this.#read = until + 1;
		this.#did = await this.#commits.did(
			range.map((at) => ({ commit: this.#ids[at]! })),
			this.#parent,
		);
		for (const at of range) {
			const did = this.#didOf(at)!;
			if (did.paths) push(this.#byPaths, did.paths, at);
			if (did.tree) push(this.#byTree, did.tree, at);
			if (did.who) push(this.#byWho, did.who, at);
			if (did.pr) push(this.#byPull, did.pr, at);
			for (const commit of did.picks ?? []) push(this.#picked, commit, at);
			/** The last one before this. The lists have the newest first. */
			const before = (list: number[] | undefined) => list?.find((i) => i > at && this.#reaches(at, i));
			for (const { commit, kept } of did.reverts) {
				const find = () => this.#find(commit) ?? before(this.#picked.get(commit));
				this.#unmet.push({ at, find, ...(kept && { kept }) });
			}
			for (const pull of did.takes ?? [])
				this.#unmet.push({ at, find: () => before(this.#byPull.get(pull)) });
		}
		const reverting: number[] = [];
		this.#unmet = this.#unmet.filter(({ at, find, kept }) => {
			const target = find();
			if (target === undefined) return true;
			if (target === at || !this.#reaches(at, target)) return false;
			reverting.push(at);
			const parents = this.#parents[target]!;
			// Who names a pull request means all of it.
			const side = kept
				? this.#find(kept)
				: this.#didOf(at)!.takes && parents.length > 1
					? parents[0]
					: undefined;
			this.#undo(side === undefined ? [target] : this.#between(target, side), at);
			return false;
		});
		for (const at of range) {
			const last = this.#rolledBackTo(at);
			if (last === undefined) continue;
			reverting.push(at);
			this.#undo(this.#between(this.#parents[at]![0]!, last), at);
		}
		await this.#study(reverting);
	}
	/** The commit after which everything was as it is after this one: what came between was taken back at once. */
	#rolledBackTo(at: number): number | undefined {
		const did = this.#didOf(at)!;
		const parents = this.#parents[at]!;
		if (!did.paths || !did.tree || parents.length !== 1) return undefined;
		return this.#byTree.get(did.tree)?.find((i) => i > parents[0]! && this.#reaches(at, i));
	}
	#find(id: string): number | undefined {
		const exact = this.#index.get(id);
		if (exact !== undefined || id.length >= 40) return exact;
		const found = this.#ids.findIndex((full) => full.startsWith(id));
		return found < 0 ? undefined : found;
	}
	#undo(targets: number[], by: number) {
		for (const target of targets) {
			if (target === by) continue;
			const list = this.#undoneBy.get(target);
			if (list) list.add(by);
			else this.#undoneBy.set(target, new Set([by]));
		}
		this.#undone.clear();
	}

	/** Later commits that did the same as these, or took it back without saying so. */
	async #study(targets: number[]) {
		let todo = targets;
		while (todo.length > 0) {
			todo = [...new Set(todo)].filter((at) => !this.#studied.has(at));
			const near = new Map<number, number[]>();
			const need = new Set<number>();
			for (const at of todo) {
				this.#studied.add(at);
				const same = this.#byPaths.get(this.#didOf(at)?.paths ?? "") ?? [];
				const mine = sortedIndex(same, at);
				const later = same.slice(Math.max(0, mine - LOOK), mine).filter((i) => this.#parents[i]!.length < 2);
				if (later.length === 0) continue;
				near.set(at, later);
				need.add(at);
				for (const i of later) need.add(i);
			}
			if (need.size > 0) {
				const steps = [...need].map((at) => ({ commit: this.#ids[at]! }));
				this.#patch = await this.#commits.patches(steps, this.#parent);
			}
			const next: number[] = [];
			for (const [at, later] of near) {
				const [did, patch] = [this.#didOf(at)!, this.#patch.get(this.#ids[at]!)!];
				const again: number[] = [];
				const back: number[] = [];
				for (const i of later) {
					const [other, change] = [this.#didOf(i)!, this.#patch.get(this.#ids[i]!)!];
					const undoes = other.exact === did.unexact || change.patch === patch.unpatch;
					const repeats = other.exact === did.exact || change.patch === patch.patch;
					if ((undoes || repeats) && this.#reaches(i, at)) (undoes ? back : again).push(i);
				}
				const merge = this.#parents[at]!.length > 1;
				if (!merge && again.length > 0) this.#again.set(at, new Set(again));
				for (const by of back) {
					// It took back the last time this was done, not every time.
					const last = Math.min(at, ...again.filter((i) => i > by && this.#reaches(by, i)));
					this.#undo(merge ? this.#between(at, this.#parents[at]![0]!) : [last], by);
				}
				next.push(...again, ...back);
			}
			todo = next;
		}
	}

	/** Merges whose whole branch was taken back by a commit that doesn't say so. */
	async #studyMerges(oldest: number) {
		const merges: number[] = [];
		for (const list of this.#byPaths.values()) {
			if (list.length < 2) continue;
			for (const at of list) if (at <= oldest && this.#parents[at]!.length > 1) merges.push(at);
		}
		await this.#study(merges);
	}

	/** The commit that took this one back, if nothing took that back. */
	#undoer(at: number): number | null {
		const known = this.#undone.get(at);
		if (known !== undefined) return known;
		// A revert comes after what it reverts, so this ends. The stack is ours: a long back and forth is fine.
		const stack = [at];
		while (stack.length > 0) {
			const top = stack.at(-1)!;
			const by = [...(this.#undoneBy.get(top) ?? [])];
			const open = by.filter((i) => !this.#undone.has(i));
			if (open.length > 0) stack.push(...open);
			else {
				this.#undone.set(top, by.find((i) => this.#undone.get(i) === null) ?? null);
				stack.pop();
			}
		}
		return this.#undone.get(at)!;
	}

	/** Commits here that were reverted, and by what. */
	undone(): Map<string, string> {
		const found = new Map<string, string>();
		for (const at of this.#undoneBy.keys()) {
			const by = this.#undoer(at);
			if (by !== null) found.set(this.#ids[at]!, this.#ids[by]!);
		}
		return found;
	}

	/** Where each of these commits stands. */
	async places(
		wanted: Iterable<string>,
		recorded: readonly Landing[],
		trace?: (away: string[]) => Promise<Traces>,
	): Promise<Map<string, Place>> {
		// A fetch can bring the branch that a squash commit was made of, so "not here" isn't for ever.
		if (recorded.length !== this.#landings || Date.now() - this.#placed > 60_000) {
			this.#places.clear();
			this.#landings = recorded.length;
			this.#placed = Date.now();
		}
		const todo = [...wanted].filter((commit) => !this.#places.has(commit));
		if (todo.length === 0) return this.#places;
		const own = todo.flatMap((commit) => this.#index.get(commit) ?? []);
		const away = todo.filter((commit) => !this.#index.has(commit));
		const traces = away.length > 0 ? await trace?.(away) : undefined;
		const landed = new Map<string, string[]>();
		for (const { from, to } of [...recorded, ...(traces?.landings ?? [])]) {
			for (const commit of from) push(landed, commit, to);
		}
		// Only what leads on from the commits we were asked about.
		const followed = new Set(todo);
		for (const commit of followed) for (const to of landed.get(commit) ?? []) followed.add(to);
		const targets = [...followed].filter((commit) => !todo.includes(commit));
		own.push(...targets.flatMap((commit) => this.#index.get(commit) ?? []));

		if (own.length > 0) {
			const oldest = own.reduce((a, b) => Math.max(a, b));
			await this.#readTo(oldest);
			await this.#studyMerges(oldest);
			await this.#study(own);
		}
		const foreign = await this.#lookAbroad(
			[...away, ...targets.filter((commit) => !this.has(commit))],
			traces?.tips ?? [],
		);

		/** The commits here that a commit came in as. */
		const instances = (commit: string) => {
			const found = new Set<number>();
			const seen = new Set([commit]);
			for (const id of seen) {
				const at = this.#index.get(id);
				if (at !== undefined) {
					found.add(at);
					for (const i of this.#again.get(at) ?? []) found.add(i);
				}
				for (const i of foreign.as.get(id) ?? []) found.add(i);
				for (const i of this.#picked.get(id) ?? []) found.add(i);
				for (const to of landed.get(id) ?? []) seen.add(to);
			}
			return [...found].sort((a, b) => a - b);
		};
		const stand = (commit: string, asked: Set<string>): Place | null => {
			const found = instances(commit);
			if (found.length === 0) return null;
			const here = found.find((at) => this.#undoer(at) === null);
			// Taken back on its own branch, before all of it was squashed. Unless it was done again since.
			for (const by of here === undefined ? [] : (foreign.reverts.get(commit) ?? [])) {
				if (asked.has(by)) continue;
				const taken = stand(by, new Set([...asked, by]));
				if (taken?.is === "here" && this.#index.get(taken.commit)! <= here!) return { is: "undone", by };
			}
			if (here !== undefined) {
				const at = this.#index.get(commit);
				return {
					is: "here",
					commit: at !== undefined && this.#undoer(at) === null ? commit : this.#ids[here]!,
				};
			}
			return { is: "undone", by: this.#ids[this.#undoer(found[0]!)!]! };
		};
		for (const commit of todo) {
			this.#places.set(commit, stand(commit, new Set([commit])) ?? foreign.why(commit));
		}
		return this.#places;
	}

	/** Parents of commits that aren't here. */
	#abroad = new Map<string, string[]>();

	/** Finds commits of other branches that came in under another id: picked, rebased or squashed. */
	async #lookAbroad(commits: string[], left: string[]) {
		const as = new Map<string, Set<number>>();
		const reverts = new Map<string, string[]>();
		const missing = new Set<string>();
		const after = new Set<string>();
		const joined = new Set<string>();
		const why = (commit: string): Place => {
			if (this.#shallow && !joined.has(commit)) return { is: "unknown" };
			if (missing.has(commit)) return { is: "elsewhere", why: "missing" };
			return { is: "elsewhere", why: after.has(commit) ? "after" : "other" };
		};
		const asked = [...new Set(commits)];
		const there: string[] = [];
		const found = await Promise.all(asked.map((commit) => this.#git.info(commit)));
		asked.forEach((commit, i) => {
			if (found[i]?.type === "commit") there.push(commit);
			else missing.add(commit);
		});
		if (!this.here || there.length === 0) return { as, reverts, why };

		const refs = (
			await this.#git.run([
				"for-each-ref",
				"--format=%(objecttype) %(objectname)",
				"refs/heads",
				"refs/remotes",
			])
		)
			.split("\n")
			.flatMap((line) => (line.startsWith("commit ") ? line.slice(7) : []));
		let tips = [...new Set(refs)].filter((commit) => !this.#index.has(commit));
		if (tips.length > TIPS) tips = [];
		tips = [...new Set([...tips, ...left.filter((commit) => !this.#index.has(commit))])];
		await this.#graph.know([...there, ...tips]);
		const beyond = this.#graph.beyond([...there, ...tips], (id) => this.#index.has(id));
		for (const [commit, parents] of beyond) this.#abroad.set(commit, parents);
		const order = [...beyond.keys()];
		/** The newest commit here that a commit was built on. */
		const base = new Map<string, number>();
		for (const commit of order.toReversed()) {
			const roots = this.#abroad
				.get(commit)!
				.flatMap((parent) => this.#index.get(parent) ?? base.get(parent) ?? []);
			if (roots.length === 0) continue;
			const root = Math.min(...roots);
			base.set(commit, root);
			joined.add(commit);
			if (root === 0) after.add(commit);
		}
		// Nothing here is newer than what they were built on: they can't have come in.
		const parted = (commit: string) => (base.get(commit) ?? 0) > 0;
		const singles = there.filter(parted);
		if (singles.length === 0) return { as, reverts, why };

		// A branch counts when it holds something that we were asked about.
		const holds = new Map<string, Set<string>>();
		const candidates = [...new Set([...tips, ...there])].filter(parted);
		let steps = 0;
		for (const tip of candidates) {
			// Thousands of long branches: the recorded landings and the code itself have to do.
			if (steps > 1_000_000) break;
			const seen = new Set([tip]);
			for (const commit of seen) {
				for (const parent of this.#abroad.get(commit) ?? []) if (this.#abroad.has(parent)) seen.add(parent);
			}
			steps += seen.size;
			if (there.some((commit) => seen.has(commit))) holds.set(tip, seen);
		}
		const branch = [...new Set([...singles, ...[...holds.values()].flatMap((seen) => [...seen])])];
		await this.#readTo(Math.max(...[...singles, ...holds.keys()].map((commit) => base.get(commit)!)));

		const wholes = [...holds.keys()].map((tip): Step => ({ commit: tip, base: this.#ids[base.get(tip)!]! }));
		const read: Step[] = [...branch.map((commit) => ({ commit })), ...wholes];
		this.#did = await this.#commits.did(read, this.#parent);
		const likely = new Map<Step, number[]>();
		for (const step of read) {
			const root = base.get(step.commit);
			if (root === undefined || root === 0) continue;
			if (!step.base && this.#abroad.get(step.commit)!.length > 1) continue;
			const same = this.#byPaths.get(this.#did.get(stepKey(step))!.paths) ?? [];
			// Newer than where they parted. An older one that did the same isn't this one coming in.
			const newer = same
				.slice(0, sortedIndex(same, root))
				.filter((at) => this.#parents[at]!.length < 2 && !this.#reaches(root, at));
			if (newer.length > 0) likely.set(step, newer.slice(-LOOK));
		}
		const came: number[] = [];
		const cameAs = (commits: Iterable<string>, at: number) => {
			came.push(at);
			for (const commit of commits) as.set(commit, (as.get(commit) ?? new Set()).add(at));
		};
		const need = [...likely].flatMap(([step, list]) => [
			step,
			...list.map((at) => ({ commit: this.#ids[at]! })),
		]);
		if (need.length > 0) this.#patch = await this.#commits.patches(need, this.#parent);
		for (const [step, list] of likely) {
			const [did, patch] = [this.#did.get(stepKey(step))!, this.#patch.get(stepKey(step))!];
			for (const at of list) {
				if (this.#didOf(at)!.exact !== did.exact && this.#patch.get(this.#ids[at]!)!.patch !== patch.patch)
					continue;
				cameAs(step.base ? holds.get(step.commit)! : [step.commit], at);
			}
		}
		for (const [tip, seen] of holds) {
			// Reordered, split or put together, and in the end everything was the same.
			const root = base.get(tip)!;
			const { tree } = this.#did.get(tip)!;
			if (!tree || tree === this.#didOf(root)?.tree) continue;
			const same = this.#byTree.get(tree)?.findLast((at) => at < root && !this.#reaches(root, at));
			if (same !== undefined) cameAs(seen, same);
		}
		// Came in with a conflict, so the patch differs. Its author, their time and its title don't.
		const twins: [commit: string, at: number][] = [];
		for (const commit of branch) {
			if (as.has(commit) || this.#abroad.get(commit)!.length > 1) continue;
			const { who } = this.#did.get(commit)!;
			const root = base.get(commit);
			if (!who || root === undefined) continue;
			const same = (this.#byWho.get(who) ?? []).filter((at) => at < root && !this.#reaches(root, at));
			if (same.length === 1 && this.#parents[same[0]!]!.length < 2) twins.push([commit, same[0]!]);
		}
		// Bots write many commits in one second with one title: a file in common has to be there too.
		const files = await this.#commits.files(twins.flatMap(([commit, at]) => [commit, this.#ids[at]!]));
		for (const [commit, at] of twins) {
			const theirs = files.get(this.#ids[at]!);
			if ([...(files.get(commit) ?? [])].some((file) => theirs?.has(file))) cameAs([commit], at);
		}
		for (const commit of branch) {
			for (const { commit: target } of this.#did.get(commit)!.reverts) {
				const full = target.length >= 40 ? target : branch.find((id) => id.startsWith(target));
				if (full && full !== commit) reverts.set(full, [...(reverts.get(full) ?? []), commit]);
			}
		}
		await this.#study(came);
		return { as, reverts, why };
	}
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

/** Where a number is in an ascending list, or where it would go. */
function sortedIndex(list: number[], value: number) {
	let [low, high] = [0, list.length];
	while (low < high) {
		const middle = (low + high) >> 1;
		if (list[middle]! < value) low = middle + 1;
		else high = middle;
	}
	return low;
}
