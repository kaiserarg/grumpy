// Which commits there are and what each was built on, kept on disk. Asking git for all of it takes longer with every
// commit, and nearly all of the answer was the same the last time.

import type { DatabaseSync } from "node:sqlite";
import type { Git } from "./git.ts";

/** Ends of branches to tell git that we know. More make the question longer, and rarely the answer shorter. */
const ENDS = 50;

export class Graph {
	#git: Git;
	/** Null when what comes before a commit can still change: a shallow clone, or replaced commits. */
	#db: DatabaseSync | null;
	/** Parents always come before their children. */
	readonly ids: string[] = [];
	readonly parents: number[][] = [];
	readonly #index = new Map<string, number>();
	#parts = 0;
	#busy: Promise<unknown> = Promise.resolve();

	constructor(git: Git, db: DatabaseSync | null) {
		this.#git = git;
		this.#db = db;
		for (const row of db?.prepare("SELECT part, commits FROM graph ORDER BY part").all() ?? []) {
			for (const line of (row.commits as string).split("\n")) {
				const [id, ...parents] = line.split(" ") as [string, ...string[]];
				this.#add(id, parents.map(Number));
			}
			this.#parts = (row.part as number) + 1;
		}
	}

	#add(id: string, parents: number[]) {
		this.#index.set(id, this.ids.length);
		this.ids.push(id);
		this.parents.push(parents);
	}
	index(id: string) {
		return this.#index.get(id);
	}

	/** Makes sure that these commits, and all before them, are known. They have to be in the repository. */
	know(commits: string[]): Promise<void> {
		const work = async () => {
			const fresh = commits.filter((id) => !this.#index.has(id));
			if (!fresh.length) return;
			const inner = new Set(this.parents.flat());
			const ends = this.ids.filter((_, i) => !inner.has(i)).slice(-ENDS);
			const input = `${[...fresh, ...ends.map((id) => `^${id}`)].join("\n")}\n`;
			const args = ["rev-list", "--topo-order", "--reverse", "--parents", "--ignore-missing", "--stdin"];
			const lines: string[] = [];
			for (const line of (await this.#git.run(args, { input })).split("\n")) {
				const [id, ...before] = line.split(" ") as [string, ...string[]];
				if (!id || this.#index.has(id)) continue;
				// Where a shallow clone ends, the parents aren't there.
				const parents = before.flatMap((parent) => this.#index.get(parent) ?? []);
				this.#add(id, parents);
				lines.push([id, ...parents].join(" "));
			}
			this.#save(lines.join("\n"));
		};
		const mine = this.#busy.then(work);
		this.#busy = mine.catch(() => {});
		return mine;
	}
	#save(commits: string) {
		if (!commits) return;
		try {
			this.#db?.prepare("INSERT INTO graph VALUES (?, ?)").run(this.#parts++, commits);
		} catch {
			// Another process was first, and counts differently from here on. Its part is as good as ours.
			this.#db = null;
		}
	}

	/** The history of a commit as `git rev-list --topo-order` gives it: no parent before all of its children. */
	history(commit: string): number[] {
		const top = this.#index.get(commit)!;
		const waiting = new Int32Array(top + 1);
		const seen = new Uint8Array(top + 1);
		seen[top] = 1;
		for (let at = top; at >= 0; at--) {
			if (!seen[at]) continue;
			for (const parent of this.parents[at]!) {
				seen[parent] = 1;
				waiting[parent]!++;
			}
		}
		const out: number[] = [];
		const stack = [top];
		while (stack.length) {
			const at = stack.pop()!;
			out.push(at);
			for (const parent of this.parents[at]!) if (--waiting[parent]! === 0) stack.push(parent);
		}
		return out;
	}
	/** These commits and all before them that `inside` doesn't have, with their parents. A child comes first. */
	beyond(commits: string[], inside: (id: string) => boolean): Map<string, string[]> {
		const out = new Map<string, string[]>();
		const seen = new Set(commits.map((id) => this.#index.get(id)!));
		for (const at of seen) {
			if (inside(this.ids[at]!)) seen.delete(at);
			else for (const parent of this.parents[at]!) seen.add(parent);
		}
		for (const at of [...seen].sort((a, b) => b - a))
			out.set(
				this.ids[at]!,
				this.parents[at]!.map((parent) => this.ids[parent]!),
			);
		return out;
	}
}
