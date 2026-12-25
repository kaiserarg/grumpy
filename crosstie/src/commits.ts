// What each commit did, kept on disk. A commit never changes, so nothing here ever goes out of date.

import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Git, GitError } from "./git.ts";
import { Graph } from "./graph.ts";

/** A commit, and what to compare it with: its first parent, or for a whole branch the commit it left from. */
export type Step = { commit: string; base?: string };
export type Did = {
	/** A hash of the paths it changed. Empty when it changed nothing. */
	paths: string;
	/** A hash of the exact change, and of the change that would take it back. */
	exact: string;
	unexact: string;
} & Said;
/** What the commit itself says, next to what it changed. */
export type Said = {
	/** The commits its message says it reverts. For a merge, with the side that was kept. */
	reverts: { commit: string; kept?: string }[];
	/** The pull requests it says it reverts. */
	takes?: number[];
	/** The pull request it is, by its first line. */
	pr?: number;
	/** The commits that `git cherry-pick -x` says it comes from. */
	picks?: string[];
	/** Everything in the repository, after it. */
	tree?: string;
	/** Author, author's time and first line. Rebasing and picking keep them, also when a conflict changes the rest. */
	who?: string;
};
/** The change without line numbers and whitespace, as git patch-id sees it, and the one that takes it back. */
export type Patch = { patch: string; unpatch: string };
export type Touch = { commit: string; old: string | null; new: string | null };

const VERSION = 3;
const SCHEMA = `
	CREATE TABLE did (step TEXT PRIMARY KEY, paths TEXT NOT NULL, exact TEXT NOT NULL, unexact TEXT NOT NULL,
		said TEXT NOT NULL) WITHOUT ROWID;
	CREATE TABLE patch (step TEXT PRIMARY KEY, patch TEXT NOT NULL, unpatch TEXT NOT NULL) WITHOUT ROWID;
	CREATE TABLE touch (path TEXT NOT NULL, commit_id TEXT NOT NULL, old TEXT, new TEXT,
		PRIMARY KEY (path, commit_id)) WITHOUT ROWID;
	CREATE TABLE moved (rebase TEXT PRIMARY KEY, commits TEXT NOT NULL) WITHOUT ROWID;
	CREATE INDEX touched ON touch (commit_id);
	CREATE TABLE renamed (commit_id TEXT PRIMARY KEY, files TEXT NOT NULL) WITHOUT ROWID;
	CREATE TABLE graph (part INTEGER PRIMARY KEY, commits TEXT NOT NULL);
	PRAGMA user_version = ${VERSION};
`;
/** Settings of the person or the repository must not change what we read. */
const PLAIN = ["--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--submodule=short"];
const BATCH = 500;
/** For a change that we couldn't read. It is like no other. */
const unread = (step: Step): Patch => ({ patch: `?${stepKey(step)}`, unpatch: `!${stepKey(step)}` });

export const stepKey = (step: Step) => (step.base ? `${step.base}..${step.commit}` : step.commit);
const digest = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 22);

export class Commits {
	#git: Git;
	#db: DatabaseSync;
	#did = new Map<string, Did>();
	#patches = new Map<string, Patch>();

	constructor(git: Git) {
		this.#git = git;
		this.#db = openCache(join(git.common, "crosstie"));
	}

	/**
	 * Reads what these commits did. `parent` gives the first parent, or null for a commit without one.
	 */
	async did(steps: Step[], parent: (commit: string) => string | null): Promise<Map<string, Did>> {
		const missing = steps.filter((step) => !this.#did.has(stepKey(step)));
		// One by one is faster than a scan until there are many.
		if (missing.length > 2000) {
			for (const row of this.#db.prepare("SELECT * FROM did").iterate()) this.#keep(row as DidRow);
		} else {
			const find = this.#db.prepare("SELECT * FROM did WHERE step = ?");
			for (const step of missing) {
				const row = find.get(stepKey(step));
				if (row) this.#keep(row as DidRow);
			}
		}
		const unread = unique(missing.filter((step) => !this.#did.has(stepKey(step))));
		for (let i = 0; i < unread.length; i += 5000) await this.#read(unread.slice(i, i + 5000), parent);
		return this.#did;
	}

	#keep(row: DidRow) {
		const { step, paths, exact, unexact, said } = row;
		this.#did.set(step, { paths, exact, unexact, ...(JSON.parse(said) as Said) });
	}

	async #read(steps: Step[], parent: (commit: string) => string | null) {
		const input = steps.map((step) => `${stepLine(step, parent)}\n`).join("");
		const commits = steps.filter((step) => !step.base).map((step) => step.commit);
		const [raw, messages] = await Promise.all([
			this.#git.run(["diff-tree", "--stdin", "--root", "--always", "-r", "-z", "--raw", ...PLAIN], { input }),
			commits.length === 0
				? ""
				: this.#git.run(
						[
							"log",
							"--no-walk=unsorted",
							"--stdin",
							"-z",
							"--no-show-signature",
							"--format=%H%n%T%n%an%x01%ae%x01%at%n%B",
						],
						{ input: `${commits.join("\n")}\n` },
					),
		]);
		const said = new Map<string, Said>();
		for (const record of messages.split("\0")) {
			const [, commit, tree, author, message = ""] = /^(\w+)\n(\w+)\n(.*)\n([\s\S]*)$/.exec(record) ?? [];
			if (commit) said.set(commit, { tree: tree!, ...saidIn(message, author!) });
		}

		const rows: DidRow[] = [];
		const touches: [path: string, touch: Touch][] = [];
		let at = -1;
		let changes: { path: string; from: string; to: string }[] = [];
		const finish = () => {
			const step = steps[at];
			if (!step) return;
			changes.sort((a, b) => (a.path < b.path ? -1 : 1));
			const hash = (line: (c: (typeof changes)[number]) => string) =>
				changes.length === 0 ? "" : digest(changes.map(line).join("\0"));
			rows.push({
				step: stepKey(step),
				paths: hash((c) => c.path),
				exact: hash((c) => `${c.path}\0${c.from}\0${c.to}`),
				unexact: hash((c) => `${c.path}\0${c.to}\0${c.from}`),
				said: JSON.stringify((!step.base && said.get(step.commit)) || { reverts: [] }),
			});
			if (!step.base) {
				for (const { path, from, to } of changes) {
					touches.push([path, { commit: step.commit, old: blobOf(from), new: blobOf(to) }]);
				}
			}
			changes = [];
		};
		const parts = raw.split("\0");
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			if (part.startsWith(":")) {
				const [mode, newMode, old, now] = part.slice(1).split(" ") as [string, string, string, string];
				changes.push({ path: parts[++i]!, from: `${mode} ${old}`, to: `${newMode} ${now}` });
			} else if (part) {
				finish();
				at++;
			}
		}
		finish();
		if (rows.length !== steps.length) throw new Error("Git's list of changes couldn't be read.");

		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.#db.prepare("INSERT OR IGNORE INTO did VALUES (?, ?, ?, ?, ?)");
			for (const r of rows) row.run(r.step, r.paths, r.exact, r.unexact, r.said);
			const touch = this.#db.prepare("INSERT OR IGNORE INTO touch VALUES (?, ?, ?, ?)");
			for (const [path, t] of touches) touch.run(path, t.commit, t.old, t.new);
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
		for (const row of rows) this.#keep(row);
	}

	/** Who changed this file, among the commits that did() has read. In no order. */
	touches(path: string): Touch[] {
		return this.#db
			.prepare("SELECT commit_id AS 'commit', old, new FROM touch WHERE path = ?")
			.all(path) as Touch[];
	}

	/** The files that each of these commits changed, for commits that did() has read. */
	changed(commits: string[]): string[][] {
		const find = this.#db.prepare("SELECT path FROM touch WHERE commit_id = ?");
		return commits.map((commit) => find.all(commit).map((row) => row.path as string));
	}

	/** What a commit gave another name: from the old one to the new one. */
	async renamed(commits: string[], parent: (commit: string) => string | null) {
		const out = new Map<string, Map<string, string>>();
		const find = this.#db.prepare("SELECT files FROM renamed WHERE commit_id = ?");
		const fresh = [...new Set(commits)].filter((commit) => {
			const row = find.get(commit);
			if (row) out.set(commit, new Map(JSON.parse(row.files as string)));
			return !row;
		});
		if (!fresh.length) return out;
		const args = ["diff-tree", "--stdin", "--always", "-r", "-z", "-M", "-l2000", "--name-status"];
		const plain = PLAIN.filter((arg) => arg !== "--no-renames");
		const input = fresh.map((commit) => `${stepLine({ commit }, parent)}\n`).join("");
		let words: string[];
		try {
			words = (await this.#git.run([...args, ...plain], { input })).split("\0");
		} catch (error) {
			// A partial clone without its remote can't compare files. Without a new name they count as gone.
			if (!(error instanceof GitError)) throw error;
			return out;
		}
		let files: Map<string, string> | undefined;
		for (let i = 0; i < words.length; i++) {
			const word = words[i]!;
			if (/^[0-9a-f]{40,64}$/.test(word)) {
				files = new Map();
				out.set(word, files);
			} else if (word.startsWith("R")) files!.set(words[++i]!, words[++i]!);
			else if (word) i++;
		}
		const keep = this.#db.prepare("INSERT OR IGNORE INTO renamed VALUES (?, ?)");
		for (const commit of fresh) keep.run(commit, JSON.stringify([...(out.get(commit) ?? [])]));
		return out;
	}

	#graph: { key: string; graph: Graph } | undefined;
	/** `changing`: names the state of a repository in which what comes before a commit isn't fixed. */
	graph(changing: string): Graph {
		if (this.#graph?.key !== changing)
			this.#graph = { key: changing, graph: new Graph(this.#git, changing ? null : this.#db) };
		return this.#graph.graph;
	}

	/** The files that each of these commits changed, asked from git. */
	async files(commits: Iterable<string>): Promise<Map<string, Set<string>>> {
		const found = new Map<string, Set<string>>();
		const input = [...new Set(commits)].map((commit) => `${commit}\n`).join("");
		if (!input) return found;
		const args = ["diff-tree", "--stdin", "--root", "--always", "-r", "-z", "--raw", ...PLAIN];
		let commit = "";
		const parts = (await this.#git.run(args, { input })).split("\0");
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			if (part.startsWith(":")) found.get(commit)!.add(parts[++i]!);
			else if (part) {
				commit = part;
				found.set(commit, new Set());
			}
		}
		return found;
	}

	async patches(steps: Step[], parent: (commit: string) => string | null): Promise<Map<string, Patch>> {
		const find = this.#db.prepare("SELECT * FROM patch WHERE step = ?");
		const missing = unique(steps).filter((step) => {
			const key = stepKey(step);
			if (this.#patches.has(key)) return false;
			const row = find.get(key) as (Patch & { step: string }) | undefined;
			if (row) this.#patches.set(key, row);
			return !row;
		});
		for (let i = 0; i < missing.length; i += BATCH) {
			const batch = missing.slice(i, i + BATCH);
			const patches = await this.#patchesOf(batch, parent);
			const keep = this.#db.prepare("INSERT OR IGNORE INTO patch VALUES (?, ?, ?)");
			this.#db.exec("BEGIN IMMEDIATE");
			batch.forEach((step, n) => {
				const { patch, unpatch } = patches[n] ?? unread(step);
				this.#patches.set(stepKey(step), { patch, unpatch });
				if (patches[n]) keep.run(stepKey(step), patch, unpatch);
			});
			this.#db.exec("COMMIT");
		}
		return this.#patches;
	}

	async #patchesOf(batch: Step[], parent: (commit: string) => string | null): Promise<(Patch | null)[]> {
		try {
			const text = await this.#git.bytes(
				[
					// A file of megabytes is data: which content it is says enough.
					...["-c", "core.bigFileThreshold=2m"],
					...["diff-tree", "--stdin", "--root", "--always", "-r", "-p", "--full-index", "-U3"],
					...["--diff-algorithm=myers", "--src-prefix=a/", "--dst-prefix=b/", ...PLAIN],
				],
				{ input: batch.map((step) => `${stepLine(step, parent)}\n`).join("") },
			);
			// Latin-1 keeps every byte apart, whatever the file's encoding is.
			const patches = readPatches(text.toString("latin1"));
			if (patches.length !== batch.length) throw new Error("Git's patches couldn't be read.");
			return patches;
		} catch (error) {
			// A partial clone without its remote. The commit messages and the ids of the files have to do.
			if (error instanceof GitError && error.isAway) return batch.map(() => null);
			// Too much text for one string. Half of it may fit.
			const { code } = error as { code?: string };
			if (code !== "ERR_STRING_TOO_LONG" && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
			if (batch.length === 1) return [unread(batch[0]!)];
			const middle = batch.length >> 1;
			const first = await this.#patchesOf(batch.slice(0, middle), parent);
			return [...first, ...(await this.#patchesOf(batch.slice(middle), parent))];
		}
	}

	/** What became of the commits of a rebase, worked out once. */
	async moved(key: string, find: () => Promise<[from: string, to: string][]>) {
		const row = this.#db.prepare("SELECT commits FROM moved WHERE rebase = ?").get(key);
		if (row) return JSON.parse((row as { commits: string }).commits) as [string, string][];
		const pairs = await find();
		this.#db.prepare("INSERT OR IGNORE INTO moved VALUES (?, ?)").run(key, JSON.stringify(pairs));
		return pairs;
	}

	close() {
		this.#db.close();
	}
}

type DidRow = { step: string; paths: string; exact: string; unexact: string; said: string };

function openCache(folder: string): DatabaseSync {
	const open = (file: string) => {
		const db = new DatabaseSync(file);
		try {
			db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
			db.exec("BEGIN IMMEDIATE");
			const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
			if (user_version !== VERSION) {
				for (const table of ["did", "patch", "touch", "moved", "renamed", "graph"])
					db.exec(`DROP TABLE IF EXISTS ${table}`);
				db.exec(SCHEMA);
			}
			db.exec("COMMIT");
			return db;
		} catch (error) {
			db.close();
			throw error;
		}
	};
	const file = join(folder, "commits.db");
	try {
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		return open(file);
	} catch (error) {
		// Damaged: it only holds what git can tell again. Anything else (read-only, full): do without a file.
		if ((error as { errcode?: number }).errcode === 26 || (error as { errcode?: number }).errcode === 11) {
			for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
			return open(file);
		}
		return open(":memory:");
	}
}

const unique = (steps: Step[]) => [...new Map(steps.map((step) => [stepKey(step), step])).values()];
/** A commit with the parent to compare it with. Git takes any commit there. */
const stepLine = (step: Step, parent: (commit: string) => string | null) => {
	const base = step.base ?? parent(step.commit);
	return base ? `${step.commit} ${base}` : step.commit;
};
const blobOf = (entry: string) => (entry.startsWith("100") ? entry.slice(7) : null);

/** The commits that a message says it reverts, in the words that git writes itself. */
export function revertsIn(message: string): Did["reverts"] {
	const found: Did["reverts"] = [];
	const text = message.slice(0, 100_000);
	for (const match of text.matchAll(/^[ \t]*This reverts commit ([0-9a-f]{7,64})\b/gim)) {
		const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 1000);
		const kept = /^[^\n]*reversing\s{1,4}changes made to ([0-9a-f]{7,64})\b/i.exec(rest)?.[1];
		found.push({ commit: match[1]!.toLowerCase(), ...(kept && { kept: kept.toLowerCase() }) });
	}
	return found;
}

function saidIn(message: string, author: string): Said {
	const text = message.slice(0, 100_000);
	const title = text.split("\n", 1)[0]!.trim();
	const numbers = (pattern: RegExp) => [...text.matchAll(pattern)].map((match) => Number(match[1]));
	// The words of GitHub: a squashed pull request ends its title with its number, a revert only names it.
	const pr = /\(#(\d{1,9})\)$/.exec(title) ?? /^Merge pull request #(\d{1,9}) /.exec(title);
	const takes = numbers(/^Reverts (?:[\w.-]+\/[\w.-]+)?#(\d{1,9})[ \t]*$/gm);
	const picks = [...text.matchAll(/^\(cherry picked from commit ([0-9a-f]{40,64})\)/gm)].map((m) => m[1]!);
	return {
		reverts: revertsIn(text),
		who: digest(`${author}\n${title}`),
		...(pr && { pr: Number(pr[1]) }),
		...(takes.length > 0 && { takes }),
		...(picks.length > 0 && { picks }),
	};
}

/** Reads `git diff-tree -p` for many commits. Each one starts with a line that is only its id. */
export function readPatches(text: string): Patch[] {
	const patches: Patch[] = [];
	let files: [string, string][] = [];
	// What a file's part says, and what the reverse of it would say.
	let does: string[] = [];
	let undoes: string[] = [];
	let removed: string[] = [];
	let added: string[] = [];
	let [oldLeft, newLeft] = [0, 0];
	let inFile = false;
	let blobs: [string, string] = ["", ""];

	const block = () => {
		for (const line of removed) does.push(`-${line}`);
		for (const line of added) does.push(`+${line}`);
		for (const line of added) undoes.push(`-${line}`);
		for (const line of removed) undoes.push(`+${line}`);
		removed = [];
		added = [];
	};
	const endFile = () => {
		block();
		if (inFile) files.push([digest(does.join("\n")), digest(undoes.join("\n"))]);
		does = [];
		undoes = [];
		inFile = false;
	};
	const endCommit = () => {
		endFile();
		const all = (side: 0 | 1) =>
			files.length === 0
				? ""
				: digest(
						files
							.map((file) => file[side])
							.sort()
							.join(),
					);
		patches.push({ patch: all(0), unpatch: all(1) });
		files = [];
	};
	const both = (line: string) => {
		does.push(line);
		undoes.push(line);
	};

	let started = false;
	for (let from = 0; from < text.length; ) {
		let end = text.indexOf("\n", from);
		if (end < 0) end = text.length;
		const line = text.slice(from, end);
		from = end + 1;
		// Inside a hunk the counts say what a line is: a removed "-- x" looks like a header.
		if (oldLeft > 0 || newLeft > 0) {
			const content = line.slice(1).replace(/\s+/g, "");
			if (line[0] === "-") {
				removed.push(content);
				oldLeft--;
			} else if (line[0] === "+") {
				added.push(content);
				newLeft--;
			} else if (line[0] !== "\\") {
				block();
				both(` ${content}`);
				oldLeft--;
				newLeft--;
			}
			continue;
		}
		if (/^[0-9a-f]{40,64}$/.test(line)) {
			if (started) endCommit();
			started = true;
			continue;
		}
		if (line.startsWith("diff --git ")) {
			endFile();
			inFile = true;
			both(line);
			continue;
		}
		const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			block();
			both("@");
			oldLeft = Number(hunk[1] ?? 1);
			newLeft = Number(hunk[2] ?? 1);
			continue;
		}
		const mode = /^(old mode|new mode|new file mode|deleted file mode) (\d+)$/.exec(line);
		if (mode) {
			const [, what, value] = mode as unknown as [string, string, string];
			const was = what === "old mode" || what === "deleted file mode";
			does.push(`${was ? "-" : "+"}mode ${value}`);
			// The reverse says the old mode first too, so sort them the same way.
			if (what === "old mode") undoes.push(`+mode ${value}`);
			else if (what === "new mode") undoes.splice(undoes.length - 1, 0, `-mode ${value}`);
			else undoes.push(`${was ? "+" : "-"}mode ${value}`);
			continue;
		}
		if (line.startsWith("Binary files ")) {
			// Nothing to compare but which content it was: the line before said that.
			does.push(`binary ${blobs[0]} ${blobs[1]}`);
			undoes.push(`binary ${blobs[1]} ${blobs[0]}`);
			continue;
		}
		const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line);
		if (index) blobs = [index[1]!, index[2]!];
	}
	if (started) endCommit();
	return patches;
}
