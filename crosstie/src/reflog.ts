// What git wrote down on this machine when work got another id: amended, rebased, or left behind on a branch.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Commits, type Step, stepKey } from "./commits.ts";
import type { Git } from "./git.ts";
import type { Traces } from "./history.ts";

type Entry = { from: string; to: string; what: string };
type Rebase = { from: string; onto: string; to: string };

/** The newest of each. Older ones were nearly always followed by newer ones, or forgotten. */
const REBASES = 50;
const TIPS = 100;
/** A longer rebase is somebody else's history, not work in progress. */
const LONG = 500;

export async function traces(git: Git, commits: Commits): Promise<Traces> {
	const landings: Traces["landings"] = [];
	const rebases: Rebase[] = [];
	const left: string[] = [];
	for (const entries of await reflogs(git)) {
		let started: { from: string; onto: string } | null = null;
		for (const { from, to, what } of entries) {
			if (/^commit \(amend\)/.test(what)) landings.push({ from: [from], to });
			// "pull --rebase origin main (start): …" too.
			else if (/\(start\): checkout /.test(what)) started = { from, onto: to };
			else if (/\(abort\)/.test(what)) started = null;
			else if (/\(finish\): returning to /.test(what)) {
				if (started && started.from !== to) rebases.push({ ...started, to });
				started = null;
			}
			// Going on in the middle of a rebase isn't leaving a branch.
			if (!/^0+$/.test(from) && (/^(checkout|reset): moving /.test(what) || started?.from === from))
				left.push(from);
		}
	}
	const there = async (commit: string) => (await git.info(commit))?.type === "commit";
	const last = [...new Set(left.reverse())].slice(0, TIPS);
	const known = await Promise.all(last.map(there));
	for (const rebase of rebases.slice(-REBASES)) {
		if (!(await Promise.all(Object.values(rebase).map(there))).every(Boolean)) continue;
		const key = `${rebase.from} ${rebase.onto} ${rebase.to}`;
		for (const [from, to] of await commits.moved(key, () => moved(git, commits, rebase)))
			landings.push({ from: [from], to });
	}
	return { landings, tips: last.filter((_, i) => known[i]) };
}

/** Which commit became which. One that was dropped on the way isn't in the answer. */
async function moved(git: Git, commits: Commits, { from, onto, to }: Rebase): Promise<[string, string][]> {
	const parents = new Map<string, string[]>();
	const list = async (tip: string) => {
		const text = await git.run(["rev-list", "--parents", `--max-count=${LONG + 1}`, tip, `^${onto}`, "--"]);
		return text.split("\n").flatMap((line) => {
			const [id, ...before] = line.split(" ");
			if (!id) return [];
			parents.set(id, before);
			return before.length > 1 ? [] : [id];
		});
	};
	const [old, now] = [await list(from), await list(to)];
	if (!old.length || !now.length || old.length > LONG || now.length > LONG) return [];
	const base = (await git.run(["merge-base", from, onto]).catch(() => "")).trim();
	const parent = (commit: string) => parents.get(commit)?.[0] ?? null;
	const step = (commit: string): Step => ({ commit });
	const wholes: Step[] = base
		? [
				{ commit: from, base },
				{ commit: to, base: onto },
			]
		: [];
	const did = await commits.did([...old, ...now].map(step), parent);
	const patches = await commits.patches([...[...old, ...now].map(step), ...wholes], parent);
	const patch = (one: Step) => patches.get(stepKey(one))!.patch;

	const pairs: [string, string][] = [];
	const lost: string[] = [];
	for (const commit of old) {
		const mine = patch(step(commit));
		const { who } = did.get(commit)!;
		const alike = now.filter((other) => did.get(other)!.who === who);
		const found =
			(mine && now.find((other) => patch(step(other)) === mine)) ||
			(alike.length === 1 ? alike[0] : undefined);
		if (found) pairs.push([commit, found]);
		else lost.push(commit);
	}
	// Put into another commit, when nothing of the whole is missing. Else we can't tell it from a dropped one.
	if (lost.length > 0 && base && patch(wholes[0]!) && patch(wholes[0]!) === patch(wholes[1]!))
		for (const commit of lost) pairs.push([commit, to]);
	return pairs;
}

/** What HEAD did in each worktree, oldest first. */
async function reflogs(git: Git): Promise<Entry[][]> {
	const worktrees = join(git.common, "worktrees");
	const names = existsSync(worktrees) ? readdirSync(worktrees) : [];
	if (existsSync(join(git.common, "reftable"))) {
		const refs = ["main-worktree/HEAD", ...names.map((name) => `worktrees/${name}/HEAD`)];
		return Promise.all(
			refs.map(async (ref) => {
				const text = await git
					.run(["log", "--walk-reflogs", "--no-show-signature", "--format=%H%x09%gs", ref, "--"])
					.catch(() => "");
				const lines = text.split("\n").filter(Boolean).reverse();
				return lines.map((line, i): Entry => {
					const [to = "", what = ""] = line.split("\t");
					return { from: lines[i - 1]?.split("\t")[0] ?? "0", to, what };
				});
			}),
		);
	}
	const files = [join(git.common, "logs", "HEAD")];
	for (const name of names) files.push(join(worktrees, name, "logs", "HEAD"));
	return files.map((file) => {
		let text: string;
		try {
			text = readFileSync(file, "latin1");
		} catch {
			return [];
		}
		const lines = text.matchAll(/^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .*?\t(.*)$/gm);
		return [...lines].map(([, from, to, what]) => ({ from: from!, to: to!, what: what! }));
	});
}
