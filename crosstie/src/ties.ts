import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { nameAndValue, onlySignature } from "./aim.ts";
import { Git, GitError } from "./git.ts";
import { Code, isAt, type Part, type Spot } from "./scan/code.ts";
import { Shelf } from "./scan/shelf.ts";
import { near, resolve } from "./scan/symbols.ts";
import type { Tie, TieInput } from "./types.ts";

/** A tie that can't be made. The message says what to write instead. */
export class TieError extends Error {
	override name = "TieError";
}

/**
 * `same`: the code is as it was, wherever it now stands in its file, also when the file has a new name.
 * `moved`: the same code, now in another file or under another name. `changed` and `gone` speak for themselves.
 */
export type Checked = {
	state: "same" | "moved" | "changed" | "gone";
	/** Where it is now. Not there when it is gone. */
	path?: string;
	symbol?: string;
	lines?: [number, number];
	/** The hash it has now. */
	hash?: string;
};

export type Ties = {
	/**
	 * Works out the hash of "src/a.ts", "src/a.ts#name" or "src/a.ts:10-20", at a commit or in the working tree.
	 * With the claim it is for, the tie covers only what can make that claim false, where the claim leaves no doubt.
	 */
	tie(input: TieInput, at?: string, claim?: string): Promise<Tie>;
	/**
	 * How each tie stands at a commit or in the working tree. `from` is the commit it was made on: git then knows
	 * renames.
	 */
	check(items: { tie: Tie; from?: string }[], at?: string, how?: How): Promise<Checked[]>;
	/** Starts to look at what is on disk, to give to the check that comes right after. */
	look(): Promise<Files>;
	/** Whether a blob holds what the tie describes. */
	has(tie: Tie, blob: string): Promise<boolean>;
	/** What a file defines, and on which lines. */
	symbols(path: string, at?: string): Promise<{ name: string; lines: [number, number] }[]>;
	close(): void;
};

export type How = {
	/** What each of these files, gone from a commit, is called there now. From the history, that is much faster. */
	follow?: (paths: string[]) => Promise<Map<string, string>>;
	looked?: Promise<Files>;
};

/** A file at one commit or on disk: its blob, or "disk:…" when git doesn't have this content. */
type Files = {
	id(path: string): string | undefined;
	/** The tree to compare with an older commit, to find renames. */
	tree: string | null;
	/** Files that aren't as the commit has them. */
	edited: Set<string>;
	/** Renames and new content that aren't in a commit yet. */
	renamed: Map<string, string>;
	fresh: string[];
	/** What was read from disk, by id. */
	data: Map<string, Buffer>;
	/** For people: "in the working tree", "at a1b2c3d". */
	where: string;
	paths(): Iterable<string>;
};
type Changes = { renamed: Map<string, string>; fresh: string[] };

/** Files read apart and kept for the next question, in bytes. */
const KEEP = 6_000_000;
const ANSWERS = 200_000;
/** A definition shorter than this can be the same by chance. */
const SMALL = 60;
/** Files to look through for something that left its own file. */
const LOOK = 200;

export function openTies(where: string | Git): Ties {
	const opened = typeof where === "string" ? Git.open(where) : Promise.resolve(where);
	// Whoever asks first gets the error.
	opened.catch(() => {});
	/** What a blob says about a part of it. A blob never changes, so neither does the answer. */
	const answers = new Map<string, Spot | null>();
	let shelf: Shelf | undefined;
	const codes = new Map<string, Code>();
	const reading = new Map<string, Promise<Code | null>>();
	const trees = new Map<string, Map<string, string>>();
	const changes = new Map<string, Changes>();
	let held = 0;
	/** Blobs that git couldn't give: a partial clone may have them later. */
	let unread = 0;

	const kept = <T>(map: Map<string, T>, key: string, value: T, most: number) => {
		map.set(key, value);
		if (map.size > most) map.delete(map.keys().next().value!);
		return value;
	};

	function code(git: Git, id: string, path: string, data?: Map<string, Buffer>): Promise<Code | null> {
		// The name decides the language, so it is part of the key.
		const key = `${id} ${posix.basename(path)}`;
		const known = codes.get(key);
		if (known) {
			codes.delete(key);
			codes.set(key, known);
			return Promise.resolve(known);
		}
		const busy = reading.get(key);
		if (busy) return busy;
		const read = async () => {
			const content = data?.get(id) ?? (id.startsWith("disk:") ? undefined : (await git.read(id))?.data);
			if (!content) {
				unread++;
				return null;
			}
			const made = new Code(path, content);
			codes.set(key, made);
			held += made.size;
			for (const [old, { size }] of codes) {
				if (held <= KEEP || old === key) break;
				codes.delete(old);
				held -= size;
			}
			return made;
		};
		const started = read().finally(() => reading.delete(key));
		reading.set(key, started);
		return started;
	}

	const onShelf = (git: Git) => (shelf ??= new Shelf(git.common));
	function recalled(git: Git, id: string, key: string): Spot | null | undefined {
		const known = answers.get(key);
		if (known !== undefined || id.startsWith("disk:")) return known;
		const before = onShelf(git).get<Spot | null>(key);
		return before === undefined ? undefined : kept(answers, key, before, ANSWERS);
	}
	function keep(git: Git, id: string, key: string, spot: Spot | null) {
		if (!id.startsWith("disk:")) onShelf(git).set(key, spot);
		return kept(answers, key, spot, ANSWERS);
	}

	async function look(
		git: Git,
		id: string,
		path: string,
		part: Part,
		hash = "",
		data?: Map<string, Buffer>,
	): Promise<Spot | null> {
		const what = part.symbol
			? `#${part.symbol}${part.signature ? " signature" : ""}`
			: part.lines
				? `:${part.lines.join("-")} ${hash}`
				: "";
		const key = `${id} ${posix.basename(path)}${what}`;
		const known = recalled(git, id, key);
		if (known !== undefined) return known;
		const file = await code(git, id, path, data);
		// Not there to be read is no answer to keep.
		if (!file) return null;
		let spot: Spot | null;
		if (part.symbol) spot = part.signature ? file.signature(part.symbol) : file.symbol(part.symbol);
		else if (part.lines) spot = (hash && file.passage(hash, part.lines)) || file.lines(...part.lines);
		else spot = file.whole();
		return keep(git, id, key, spot);
	}

	async function treeOf(git: Git, tree: string): Promise<Map<string, string>> {
		const known = trees.get(tree);
		if (known) return known;
		const files = new Map<string, string>();
		for (const entry of (await git.run(["ls-tree", "-r", "-z", tree])).split("\0")) {
			const tab = entry.indexOf("\t");
			if (tab > 0) files.set(entry.slice(tab + 1), entry.slice(0, tab).split(" ")[2]!);
		}
		return kept(trees, tree, files, 8);
	}

	async function filesAt(git: Git, at: string): Promise<Files> {
		const tree = (await git.info(`${at}^{tree}`))?.oid;
		if (!tree) throw new TieError(`There is no commit ${at} in this repository.`);
		const files = await treeOf(git, tree);
		return {
			id: (path) => files.get(path),
			tree,
			edited: new Set(),
			renamed: new Map(),
			fresh: [],
			data: new Map(),
			where: `at ${/^[0-9a-f]{40,}$/.test(at) ? at.slice(0, 7) : at}`,
			paths: () => files.keys(),
		};
	}

	async function filesOnDisk(git: Git): Promise<Files> {
		const [tree, status] = await Promise.all([
			git.info("HEAD^{tree}").then((found) => found?.oid ?? null),
			git.run([
				"status",
				"--porcelain=v1",
				"-z",
				"--find-renames",
				"--untracked-files=all",
				"--ignore-submodules=all",
			]),
		]);
		const committed = tree ? await treeOf(git, tree) : new Map<string, string>();
		const edited = new Set<string>();
		const renamed = new Map<string, string>();
		const entries = status.split("\0");
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i]!;
			if (entry.length < 4) continue;
			const path = entry.slice(3);
			edited.add(path);
			if (/[RC]/.test(entry.slice(0, 2))) {
				const old = entries[++i]!;
				if (entry.slice(0, 2).includes("R")) {
					renamed.set(old, path);
					edited.add(old);
				}
			}
		}
		const root = realpathSync(git.root);
		const found = new Map<string, string | undefined>();
		const data = new Map<string, Buffer>();
		const id = (path: string) => {
			if (!edited.has(path) && committed.has(path)) return committed.get(path);
			if (!found.has(path)) found.set(path, fromDisk(root, path, data));
			return found.get(path);
		};
		return {
			id,
			tree,
			edited,
			renamed,
			fresh: [...edited].filter((path) => id(path) !== undefined),
			data,
			where: "in the working tree",
			paths: () => new Set([...committed.keys(), ...edited].filter((path) => !edited.has(path) || id(path))),
		};
	}
	/** Paths can come from someone else's log, so nothing outside the repository is read. */
	function fromDisk(root: string, path: string, into: Map<string, Buffer>): string | undefined {
		if (!inside(path)) return undefined;
		const full = join(root, path);
		let data: Buffer;
		try {
			const folder = realpathSync(join(full, ".."));
			if (folder !== root && !folder.startsWith(root + sep)) return undefined;
			const stat = lstatSync(full);
			// Git keeps where a link points to, not what is there.
			if (stat.isSymbolicLink()) data = Buffer.from(readlinkSync(full));
			else if (stat.isFile()) data = readFileSync(full);
			else return undefined;
		} catch {
			return undefined;
		}
		const id = `disk:${createHash("sha256").update(data).digest("hex")}`;
		into.set(id, data);
		return id;
	}
	const files = (git: Git, at?: string) => (at === undefined ? filesOnDisk(git) : filesAt(git, at));

	/** What became of files between commits and one tree, asked for all commits in one go. */
	async function since(
		git: Git,
		commits: Iterable<string>,
		tree: string,
		renames: boolean,
	): Promise<Map<string, Changes>> {
		const out = new Map<string, Changes>();
		const ask: { commit: string; from: string }[] = [];
		await Promise.all(
			[...new Set(commits)].map(async (commit) => {
				const from = (await git.info(`${commit}^{tree}`))?.oid;
				if (!from) return;
				const known =
					from === tree ? { renamed: new Map(), fresh: [] } : changes.get(`${from} ${tree} ${renames}`);
				if (known) out.set(commit, known);
				else ask.push({ commit, from });
			}),
		);
		if (!ask.length) return out;
		const pairs = [...new Set(ask.map(({ from }) => from))];
		const said = await git.run(
			[
				...["diff-tree", "--stdin", "-r", "-z", "--name-status"],
				...(renames ? ["-M", "-l2000"] : ["--no-renames"]),
			],
			{ input: pairs.map((from) => `${from} ${tree}\n`).join("") },
		);
		const byTree = new Map<string, Changes>(pairs.map((from) => [from, { renamed: new Map(), fresh: [] }]));
		let now: Changes | undefined;
		const words = said.split("\0");
		for (let i = 0; i < words.length; i++) {
			let word = words[i]!;
			// Each pair starts with a line of its own: "<tree> <tree>\n".
			const head = /^([0-9a-f]{40,64}) [0-9a-f]{40,64}\n/.exec(word);
			if (head) {
				now = byTree.get(head[1]!);
				word = word.slice(head[0].length);
			}
			if (!word || !now) continue;
			if (word[0] === "R") {
				now.renamed.set(words[i + 1]!, words[i + 2]!);
				now.fresh.push(words[i + 2]!);
				i += 2;
			} else {
				if (word !== "D") now.fresh.push(words[i + 1]!);
				i++;
			}
		}
		for (const [from, change] of byTree) kept(changes, `${from} ${tree} ${renames}`, change, 500);
		for (const { commit, from } of ask) out.set(commit, byTree.get(from)!);
		return out;
	}

	/** The same definition in one of these files: its text covers its name, so only the class around it can differ. */
	async function elsewhere(git: Git, now: Files, tie: Tie, paths: Iterable<string>): Promise<Checked | null> {
		const name = tie.symbol!.split(".").at(-1)!;
		// Two functions that take the same are not one that moved.
		if (tie.signature) return null;
		for (const { path } of closest(paths, tie.path)) {
			const id = now.id(path);
			const file = id && (await code(git, id, path, now.data));
			if (!file || file.isData || !file.mentions(name)) continue;
			for (const symbol of file.symbols.keys()) {
				if (symbol !== name && !symbol.endsWith(`.${name}`)) continue;
				const spot = file.symbol(symbol)!;
				// "id: string" stands in many classes. Finding it in another one says nothing.
				if (isAt(tie, spot) && (symbol === tie.symbol || file.length(symbol) > SMALL))
					return { state: "moved", path, ...spot };
			}
		}
		return null;
	}

	/** Its file is gone, and one new file has the same thing in it with other content: moved and changed at once. */
	async function rewritten(git: Git, now: Files, tie: Tie, paths: string[]): Promise<Checked | undefined> {
		const found: (Checked & { alike: number })[] = [];
		for (const { path, alike } of closest(paths, tie.path)) {
			if (!tie.symbol && !alike) break;
			const id = now.id(path);
			const spot = id && (await look(git, id, path, tie, tie.hash, now.data));
			if (spot)
				found.push({
					state: isAt(tie, spot) && !tie.signature ? "same" : "changed",
					path,
					alike,
					...spot,
				});
		}
		const [best, next] = found;
		if (!best || best.alike === next?.alike) return undefined;
		const { alike: _, ...checked } = best;
		return checked;
	}

	async function check(
		items: { tie: Tie; from?: string }[],
		at?: string,
		{ follow, looked }: How = {},
	): Promise<Checked[]> {
		const git = await opened;
		if (!items.length) return [];
		const now = await (looked ?? files(git, at));
		const out: (Checked | undefined)[] = [];
		let lost: number[] = [];
		/** At a path: same, changed, or nothing when the symbol isn't there. */
		const standAt = async (
			tie: Tie,
			from: string | undefined,
			path: string,
		): Promise<Checked | undefined> => {
			const id = now.id(path);
			if (!id) return undefined;
			let spot = await look(git, id, path, tie, tie.hash, now.data);
			if (!spot && !tie.lines) return undefined;
			if (spot && isAt(tie, spot)) return { state: "same", path, ...spot };
			if (tie.lines && from) {
				// With the text as it was we can also find it in another shape.
				const then = await git.read(`${from}:${tie.path}`);
				const old = then?.type === "blob" ? new Code(tie.path, then.data) : null;
				if (old && old.lines(...tie.lines)?.hash === tie.hash)
					spot = (await code(git, id, path, now.data))?.reformatted(old.folded(...tie.lines)) ?? spot;
				if (spot && isAt(tie, spot)) return { state: "same", path, ...spot };
			}
			return { state: "changed", path, ...spot };
		};
		const byPath = new Map<string, number[]>();
		items.forEach(({ tie }, i) => {
			const group = byPath.get(tie.path);
			if (group) group.push(i);
			else byPath.set(tie.path, [i]);
		});
		const groups = [...byPath.values()];
		// File by file, so that each is taken apart once. Many at a time from git, but not more than fit in memory.
		for (let start = 0; start < groups.length; start += 100)
			await Promise.all(
				groups.slice(start, start + 100).map(async (group) => {
					for (const i of group) {
						const { tie, from } = items[i]!;
						out[i] = await standAt(tie, from, tie.path);
						if (!out[i]) lost.push(i);
					}
				}),
			);
		// What became of code that isn't where it was takes long to find out, and between two commits never changes.
		const here = follow && lost.length ? (await git.info(`${at ?? "HEAD"}^{commit}`))?.oid : "";
		const keyOf = ({ tie, from }: (typeof items)[number]) =>
			here && from
				? `lost ${here} ${from} ${JSON.stringify([tie.path, tie.symbol, tie.lines, tie.signature, tie.hash])}`
				: "";
		const extensions = new Set(now.fresh.map(extension));
		/** Whether the commit alone gives this answer: nothing that was edited since plays a part. */
		const settled = ({ tie }: (typeof items)[number], { state, path }: Checked) =>
			!now.edited.has(tie.path) &&
			!(path && now.edited.has(path)) &&
			(state === "same" || state === "moved" || !extensions.has(extension(tie.path)));
		if (here)
			lost = lost.filter((i) => {
				const key = keyOf(items[i]!);
				const known = key && onShelf(git).get<Checked>(key);
				if (!known || !settled(items[i]!, known)) return true;
				out[i] = known;
				return false;
			});
		if (!lost.length) {
			shelf?.flush();
			return out as Checked[];
		}

		const commits = lost.flatMap((i) => items[i]!.from || []);
		const past = now.tree ? await since(git, commits, now.tree, !follow) : new Map<string, Changes>();
		const gone = new Set(lost.map((i) => items[i]!.tie.path).filter((path) => !now.id(path)));
		const followed = follow && gone.size ? await follow([...gone]) : new Map<string, string>();
		const byName = new Map<string, string[]>();
		for (const i of lost) {
			const { tie, from } = items[i]!;
			const before = unread;
			const change = from ? past.get(from) : undefined;
			const committed = followed.get(tie.path) ?? change?.renamed.get(tie.path) ?? tie.path;
			const path = now.renamed.get(committed) ?? committed;
			if (path !== tie.path) out[i] = await standAt(tie, from, path);
			if (out[i]) continue;
			let places = [tie.path, path, ...now.fresh, ...(change?.fresh ?? [])];
			if (!change && !now.id(tie.path)) {
				// Without its commit we don't know what happened since, but a moved file often keeps its name.
				if (!byName.size)
					for (const p of now.paths()) {
						const name = posix.basename(p);
						const same = byName.get(name);
						if (same) same.push(p);
						else byName.set(name, [p]);
					}
				places = [...places, ...(byName.get(posix.basename(tie.path)) ?? [])];
			}
			if (tie.symbol) out[i] = (await elsewhere(git, now, tie, places)) ?? undefined;
			else if (!tie.lines)
				for (const p of new Set(places.filter((p) => extension(p) === extension(tie.path)).slice(0, LOOK))) {
					const id = now.id(p);
					const spot = id && (await look(git, id, p, {}, "", now.data));
					if (spot && isAt(tie, spot)) {
						out[i] = { state: "same", path: p, ...spot };
						break;
					}
				}
			if (!out[i] && !now.id(tie.path)) out[i] = await rewritten(git, now, tie, places);
			out[i] ??= { state: "gone" };
			const key = change && keyOf(items[i]!);
			if (key && unread === before && settled(items[i]!, out[i]!)) onShelf(git).set(key, out[i]);
		}
		shelf?.flush();
		return out as Checked[];
	}

	async function tie(input: TieInput, at?: string, claim?: string): Promise<Tie> {
		const git = await opened;
		const now = await files(git, at);
		const asked =
			typeof input === "string"
				? parse(input, git.root, now)
				: { ...input, path: clean(input.path, git.root) };
		const { path, symbol, lines } = asked;
		if (symbol && lines)
			throw new TieError(`Tie to ${path}#${symbol} or to ${path}:${lines.join("-")}, not to both.`);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we look for
		if (/[\u0000-\u001f\u007f]/.test(path))
			throw new TieError(`${JSON.stringify(path)} has a control character in its name. Those aren't kept.`);
		if (!inside(path))
			throw new TieError(`"${path}" is not a file in this repository. Give a path from its top folder.`);
		const id = now.id(path);
		if (!id) throw new TieError(await missing(git, now, path));
		if (at === undefined && id.startsWith("disk:")) {
			const ignored = await git
				// This command refuses to run with the setting the others need.
				.run(["check-ignore", "--", `./${path}`], { env: { GIT_LITERAL_PATHSPECS: "0" } })
				.catch((error: GitError) => {
					if (error instanceof GitError && error.code === 1) return "";
					const module = /is in submodule '(.+)'/.exec(error.message)?.[1];
					if (module) {
						const why = `${module} is another repository, with a memory of its own`;
						throw new TieError(`${why}. Tie to a file in this one.`);
					}
					throw error;
				});
			if (ignored)
				throw new TieError(
					`${path} is ignored by git, so no commit will have it. Tie to a file that git follows.`,
				);
		}
		const file = await code(git, id, path, now.data);
		// A submodule is a commit, not a file.
		if (!file) throw new TieError(`${path} is another repository. Tie to a file in this one.`);
		if (symbol !== undefined) {
			const names = resolve(file.symbols.keys(), symbol, file.lang === "binary" ? "text" : file.lang);
			if (names.length === 1) {
				const name = names[0]!;
				const text = file.signatureText(name);
				const narrow =
					(typeof input !== "string" && input.signature) ||
					(claim && text && onlySignature(claim, { path, symbol: name, signature: text }));
				if (narrow && text) return { path, symbol: name, signature: true, hash: file.signature(name)!.hash };
				return { path, symbol: name, hash: file.symbol(name)!.hash };
			}
			throw new TieError(unclear(file, path, symbol, names));
		}
		if (lines) {
			const [from, to] = lines;
			const count = file.starts.length;
			if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from))
				throw new TieError(`"${path}:${from}-${to}" is not a range of lines. Write it as ${path}:10-20.`);
			if (file.lang === "binary") throw new TieError(`${path} isn't text. Tie to the whole file: "${path}".`);
			if (to > count)
				throw new TieError(
					`${path} has ${count} ${count === 1 ? "line" : "lines"} ${now.where}, so ${path}:${from}-${to} doesn't exist.`,
				);
			const spot = file.lines(from, to);
			if (!spot) throw new TieError(`${path}:${from}-${to} is empty. Choose lines with something on them.`);
			return { path, lines: [from, to], hash: spot.hash };
		}
		const said = claim ? nameAndValue(claim, path) : null;
		const constant = said && file.constant(said.name, said.value);
		if (constant) return { path, symbol: constant, hash: file.symbol(constant)!.hash };
		return { path, hash: file.whole().hash };
	}

	async function missing(git: Git, now: Files, path: string): Promise<string> {
		const all = [...now.paths()];
		const folder = `${path.replace(/\/+$/, "")}/`;
		if (path === "" || path === "." || all.some((p) => p.startsWith(folder)))
			return `${path || "."} is a folder. Tie to the file in it that matters, or to a symbol: "${folder}file.ts#name".`;
		const name = posix.basename(path);
		const same = all.filter((p) => posix.basename(p) === name).slice(0, 3);
		const close = same.length
			? same
			: near(
					all.map((p) => posix.basename(p).replace(/\.[^.]*$/, "")),
					name.replace(/\.[^.]*$/, ""),
				).flatMap((stem) =>
					all.filter((p) => posix.basename(p).replace(/\.[^.]*$/, "") === stem).slice(0, 2),
				);
		const hint = close.length
			? ` Did you mean ${[...new Set(close)].slice(0, 3).join(" or ")}?`
			: ` Paths start at ${git.root}.`;
		return `There is no ${path} ${now.where}.${hint}`;
	}

	return {
		tie,
		check,
		look() {
			const files = opened.then(filesOnDisk);
			// Whoever checks with it gets the error.
			files.catch(() => {});
			return files;
		},
		async has(tie, blob) {
			const git = await opened;
			const key = `${blob} ${posix.basename(tie.path)}?${tie.symbol ?? ""} ${tie.hash}`;
			const known = recalled(git, blob, key);
			if (known !== undefined) return known !== null;
			let spot = await look(git, blob, tie.path, tie, tie.hash);
			// A partial clone may lack it for now. That is no answer to keep.
			if (!spot && !(await code(git, blob, tie.path))) return false;
			if (!isAt(tie, spot) && tie.symbol && !tie.signature) {
				const file = await code(git, blob, tie.path);
				const name = tie.symbol.split(".").at(-1)!;
				for (const symbol of file && !file.isData ? file.symbols.keys() : [])
					if ((symbol === name || symbol.endsWith(`.${name}`)) && isAt(tie, file!.symbol(symbol))) {
						spot = { hash: tie.hash };
						break;
					}
			}
			return keep(git, blob, key, isAt(tie, spot) ? spot : null) !== null;
		},
		async symbols(path, at) {
			const git = await opened;
			const now = await files(git, at);
			const id = now.id(clean(path, git.root));
			const file = id && (await code(git, id, path, now.data));
			if (!file) return [];
			return [...file.symbols.keys()]
				.map((name) => ({ name, lines: file.symbol(name)!.lines! }))
				.sort((a, b) => a.lines[0] - b.lines[0]);
		},
		close() {
			shelf?.close();
			shelf = undefined;
			answers.clear();
			codes.clear();
			trees.clear();
			if (typeof where === "string") opened.then((git) => git.close()).catch(() => {});
		},
	};
}

/** Files that could be the new place of one, those with the most of its path first. */
function closest(paths: Iterable<string>, path: string): { path: string; alike: number }[] {
	const own = path.split("/").reverse();
	return [...new Set(paths)]
		.filter((other) => extension(other) === extension(path))
		.map((other) => {
			const parts = other.split("/").reverse();
			let alike = 0;
			while (alike < own.length && own[alike] === parts[alike]) alike++;
			return { path: other, alike };
		})
		.sort((a, b) => b.alike - a.alike)
		.slice(0, LOOK);
}

const extension = (path: string) => posix.extname(path).toLowerCase();
const inside = (path: string) =>
	path !== "" &&
	!isAbsolute(path) &&
	!path.includes("\0") &&
	!path.split(/[\\/]/).some((part) => part === ".." || part.toLowerCase() === ".git");

/** As git writes it: from the top folder, without "./". */
function clean(path: string, root: string): string {
	let from = path.trim();
	if (isAbsolute(from)) {
		let real = from;
		try {
			real = join(realpathSync(join(from, "..")), posix.basename(from));
		} catch {}
		const short = relative(realpathSync(root), real);
		if (!short.startsWith("..") && !isAbsolute(short)) from = short.split(sep).join("/");
	}
	return from === "" ? "" : posix.normalize(from).replace(/^\.\//, "");
}

function parse(input: string, root: string, now: Files): Omit<Tie, "hash"> {
	const whole = clean(input, root);
	if (inside(whole) && now.id(whole)) return { path: whole };
	const range = /^(.+?)(?::|#L)(\d+)(?:[-–](?:L)?(\d+))?$/.exec(input.trim());
	if (range) {
		const from = Number(range[2]);
		return { path: clean(range[1]!, root), lines: [from, Number(range[3] ?? from)] };
	}
	// A name can have a "#" in it (class C { #count }), and so can a path.
	const text = input.trim();
	let first: Omit<Tie, "hash"> | undefined;
	for (let at = text.indexOf("#"); at > 0; at = text.indexOf("#", at + 1)) {
		const split = { path: clean(text.slice(0, at), root), symbol: text.slice(at + 1).trim() };
		if (inside(split.path) && now.id(split.path)) return split;
		first ??= split;
	}
	return first ?? { path: whole };
}

function unclear(file: Code, path: string, asked: string, names: string[]): string {
	if (names.length) {
		const some = names.slice(0, 5).map((name) => `${path}#${name}`);
		const more = names.length > 5 ? `, and ${names.length - 5} more` : "";
		return `${path} has ${names.length} symbols called ${asked}: ${some.join(", ")}${more}. Write out which one.`;
	}
	const instead = `Tie to lines (${path}:10-20) or to the whole file (${path}).`;
	if (!asked) return `There is no name after the "#" in "${path}#". ${instead}`;
	if (file.lang === "binary" || file.lang === "text")
		return `Crosstie can't find symbols in ${path}. ${instead}`;
	const close = near(file.symbols.keys(), asked);
	if (close.length)
		return `${path} has no symbol ${asked}. Did you mean ${close.join(" or ")}? If not: ${instead[0]!.toLowerCase()}${instead.slice(1)}`;
	const all = [...file.symbols.keys()].filter((name) => file.lang === "markdown" || !name.includes("."));
	const has = all.length ? ` It has ${all.slice(0, 8).join(", ")}${all.length > 8 ? " and more" : ""}.` : "";
	return `${path} has no symbol ${asked}.${has} ${instead}`;
}
