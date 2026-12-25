import type { Git } from "../src/git.ts";
import { functionsIn, type Kind, readable, renames, type Value, valuesIn } from "./values.ts";

/** Something with one value at a time, like the constant MAX in lib/route.js. */
export type Subject = { id: string; path: string; name: string; kind: Kind };
export type Change = {
	subject: Subject;
	commit: string;
	/** Null when it was taken out. */
	value: string | null;
	revert: boolean;
	first: boolean;
};
export type Commit = { sha: string; parents: string[]; time: number; reverts: string[] };
export type Replay = {
	commits: Commit[];
	/** Oldest first, a commit after its parents. */
	changes: Change[];
	/** What every value is on a commit. */
	at(commit: string): Promise<Map<string, string>>;
};

export const subjectId = (path: string, name: string) => `${path}#${name}`;

/** Walks the whole history once and writes down every change of a value. Merges count when they made up a value. */
export async function replay(git: Git, tip: string): Promise<Replay> {
	const log = await git.run([
		...["log", "--topo-order", "--reverse", "--raw", "-c", "--no-abbrev", "--no-renames", "-z"],
		...["--format=%x01%H%x02%P%x02%ct%x02%B%x02", tip],
	]);
	const cache = new Map<string, { values: Map<string, Value>; bodies: ReturnType<typeof functionsIn> }>();
	const nothing = { values: new Map<string, Value>(), bodies: new Map() };
	const read = async (blob: string, path: string) => {
		if (/^0+$/.test(blob)) return nothing;
		const key = `${blob} ${path}`;
		let known = cache.get(key);
		if (!known) {
			const text = (await git.read(blob))?.data.toString() ?? "";
			known = { values: valuesIn(path, text), bodies: functionsIn(path, text) };
			cache.set(key, known);
		}
		return known;
	};

	const commits: Commit[] = [];
	const changes: Change[] = [];
	const known = new Map<string, Subject>();
	/** "path#name" of a function now, to the subject it has been since it got its first name. */
	const chains = new Map<string, Subject>();
	for (const record of log.split("\x01").slice(1)) {
		const [sha, parents, time, body, rest = ""] = record.split("\x02") as [
			string,
			string,
			string,
			string,
			string?,
		];
		const reverts = [...body.matchAll(/This reverts commit ([0-9a-f]{40})/g)].map((match) => match[1]!);
		commits.push({ sha, parents: parents.split(" ").filter(Boolean), time: Number(time), reverts });
		const words = rest.split("\0").map((word) => word.replace(/^\n+/, ""));
		for (let i = 0; i < words.length; i++) {
			const colons = /^:+/.exec(words[i]!)?.[0].length;
			if (!colons) continue;
			const ids = words[i]!.slice(colons)
				.split(" ")
				.slice(colons + 1, 2 * colons + 2);
			const path = words[++i]!;
			if (!readable(path)) continue;
			const before = await Promise.all(ids.slice(0, colons).map((id) => read(id, path)));
			const after = await read(ids[colons]!, path);
			const names = new Set([...after.values.keys(), ...before.flatMap(({ values }) => [...values.keys()])]);
			for (const name of names) {
				const now = after.values.get(name);
				if (before.some(({ values }) => values.get(name)?.value === now?.value)) continue;
				const id = subjectId(path, name);
				const kind = now?.kind ?? before.find(({ values }) => values.has(name))!.values.get(name)!.kind;
				const first = !known.has(id);
				const subject = known.get(id) ?? { id, path, name, kind };
				known.set(id, subject);
				changes.push({ subject, commit: sha, value: now?.value ?? null, revert: reverts.length > 0, first });
			}
			if (colons > 1) continue;
			for (const [old, now] of renames(before[0]!.bodies, after.bodies)) {
				const id = subjectId(path, old);
				const chain = chains.get(id);
				const subject = chain ?? { id: `${id}()`, path, name: old, kind: "function" as const };
				// Where the first name came from was not looked for: the note about it is from just before.
				if (!chain) {
					const parent = commits.at(-1)!.parents[0]!;
					changes.push({ subject, commit: parent, value: old, revert: false, first: true });
				}
				chains.set(subjectId(path, now), subject);
				changes.push({ subject, commit: sha, value: now, revert: reverts.length > 0, first: false });
			}
		}
	}

	const functions = new Map<string, Set<string>>();
	const subjects = new Map<string, Subject>();
	for (const { subject, value } of changes) {
		if (subject.kind !== "function" || value === null) continue;
		subjects.set(subject.id, subject);
		functions.set(subject.id, (functions.get(subject.id) ?? new Set()).add(value));
	}
	return {
		commits,
		changes,
		async at(commit) {
			const out = new Map<string, string>();
			const bodies = new Map<string, Set<string>>();
			for (const entry of (await git.run(["ls-tree", "-r", "-z", commit])).split("\0")) {
				const tab = entry.indexOf("\t");
				const path = entry.slice(tab + 1);
				if (tab < 0 || !readable(path)) continue;
				const file = await read(entry.slice(0, tab).split(" ")[2]!, path);
				for (const { name, value } of file.values.values()) out.set(subjectId(path, name), value);
				bodies.set(path, new Set(file.bodies.keys()));
			}
			for (const [id, names] of functions) {
				const here = [...names].filter((name) => bodies.get(subjects.get(id)!.path)?.has(name));
				if (here.length === 1) out.set(id, here[0]!);
			}
			return out;
		},
	};
}
