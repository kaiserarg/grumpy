import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { type Git, GitError } from "./git.ts";
import type { Event, Id } from "./types.ts";

/** An event before it has its id. */
export type NewEvent = Event extends infer E ? (E extends Event ? Omit<E, "id"> : never) : never;
/** A line in the log that can't be used. It stays where it is. */
export type Damaged = { path: string; reason: string; line: string };

const REF = "refs/crosstie/log";

// --- Events ---

/** JSON with sorted keys and no spaces: the same event is the same text everywhere. */
export function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonical(item ?? null)).join(",")}]`;
	if (value && typeof value === "object") {
		const fields = Object.entries(value)
			.filter(([, field]) => field !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : 1));
		return `{${fields.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** The first 26 characters of the base32 SHA-256 of the event without its id. */
export function idOf(event: object): Id {
	const hash = createHash("sha256")
		.update(canonical({ ...event, id: undefined }))
		.digest();
	let id = "";
	let bits = 0;
	let held = 0;
	for (const byte of hash) {
		held = ((held << 8) | byte) & 0xfff;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			id += "abcdefghijklmnopqrstuvwxyz234567"[(held >> bits) & 31];
		}
	}
	return id.slice(0, 26);
}

const MAX_LINE = 256 * 1024;
const ID = /^[a-z2-7]{26}$/;
const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/;
const KINDS = ["fact", "decision", "rule", "failed", "question", "howto"];
const TYPES = ["piece", "confirm", "refute", "withdraw", "landed", "seen"];

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = 2000): value is string =>
	typeof value === "string" && value.trim() !== "" && value.length <= max;
/** Text on one line, without control characters: it is shown in terminals and given to git. */
const isLine = (value: unknown, max = 500): value is string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we look for
	isText(value, max) && !/[\u0000-\u001f\u007f]/.test(value);
const isList = (value: unknown, of: (item: unknown) => boolean) => Array.isArray(value) && value.every(of);
const isId = (value: unknown) => typeof value === "string" && ID.test(value);
const isSha = (value: unknown) => typeof value === "string" && SHA.test(value);
/** Where it was learned. Empty in a repository that has no commit yet. */
const isPlace = (value: unknown) => value === "" || isSha(value);
const maybe = (value: unknown, is: (value: unknown) => boolean) => value === undefined || is(value);

/** Ties come from teammates too, and their paths are opened: none may lead out of the repository. */
function isPath(value: unknown) {
	return (
		isLine(value, 1000) &&
		!/^([/\\]|[a-z]:)/i.test(value) &&
		!value
			.split(/[/\\]/)
			.some((part) => part === "" || part === "." || part === ".." || /^\.git$/i.test(part))
	);
}
function isTie(tie: unknown) {
	return (
		isObject(tie) &&
		isPath(tie.path) &&
		isLine(tie.hash) &&
		maybe(tie.symbol, isLine) &&
		maybe(tie.signature, (signature) => signature === true) &&
		maybe(
			tie.lines,
			(lines) =>
				isList(lines, (line) => Number.isSafeInteger(line) && (line as number) > 0) &&
				(lines as number[]).length === 2 &&
				(lines as number[])[0]! <= (lines as number[])[1]!,
		)
	);
}

/** What is wrong with an event, or null. Fields we don't know are left alone: a newer Crosstie wrote them. */
function wrong(event: unknown): string | null {
	if (!isObject(event)) return "not an event";
	const by = event.by;
	const checks: Record<string, boolean> = {
		t: isLine(event.t, 40),
		on: typeof event.on === "string" && TIME.test(event.on),
		by:
			isObject(by) &&
			isLine(by.agent, 200) &&
			["person", "agent", "outside"].includes(by.trust as string) &&
			[by.model, by.run, by.task].every((field) => maybe(field, isLine)),
	};
	switch (event.t) {
		case "piece":
			checks.kind = KINDS.includes(event.kind as string);
			checks.claim = isLine(event.claim, 240);
			checks.why = maybe(event.why, isText);
			checks.slot = maybe(event.slot, (slot) => isLine(slot, 200));
			checks.value = maybe(event.value, (value) => typeof value === "string" && value.length <= 2000);
			checks.ties = isList(event.ties, isTie);
			checks.from = isList(event.from, isId);
			checks.replaces = maybe(event.replaces, (ids) => isList(ids, isId));
			checks.proof = maybe(event.proof, isText);
			checks.at = isPlace(event.at);
			break;
		case "confirm":
			checks.piece = isId(event.piece);
			checks.ties = isList(event.ties, isTie);
			checks.at = isPlace(event.at);
			checks.how = ["read", "proof", "person"].includes(event.how as string);
			break;
		case "refute":
			checks.piece = isId(event.piece);
			checks.reason = isText(event.reason);
			checks.at = isPlace(event.at);
			break;
		case "withdraw":
			checks.piece = maybe(event.piece, isId);
			checks.run = maybe(event.run, isLine);
			checks["piece or run"] = (event.piece === undefined) !== (event.run === undefined);
			checks.reason = isText(event.reason);
			break;
		case "landed":
			checks.from = isList(event.from, isSha);
			checks.to = isSha(event.to);
			break;
		case "seen":
			checks.run = isLine(event.run);
			checks.pieces = isList(event.pieces, isId);
			checks.at = isPlace(event.at);
	}
	const bad = Object.keys(checks).filter((field) => !checks[field]);
	return bad.length ? `bad ${bad.join(", ")}` : null;
}

/** Reads a line of the log, which anyone with write access to the remote may have written. */
export function parse(line: string): { event: Event } | { reason: string } {
	if (line.length > MAX_LINE) return { reason: "too long" };
	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch {
		return { reason: "not JSON" };
	}
	try {
		const reason = wrong(event);
		if (reason) return { reason };
		if ((event as Event).id !== idOf(event as Event)) return { reason: "the id doesn't match the content" };
		return { event: event as Event };
	} catch (error) {
		// A hundred thousand brackets are short to write and too deep to walk.
		if (error instanceof RangeError) return { reason: "nested too deeply" };
		throw error;
	}
}

// --- Where events are kept ---

/*
 * 2026-07/14/k.jsonl: the day it happened, then the first character of its id. The lines are sorted. So the
 * tree depends on the set of events and nothing else: two clones with the same events have the same tree,
 * merging is a union of lines file by file, and an append writes one small file and the three folders above it.
 */
const FILE = /^\d{4}-\d\d\/\d\d\/[a-z2-7]\.jsonl$/;
const fileOf = (event: { id: Id; on: string }) =>
	`${event.on.slice(0, 7)}/${event.on.slice(8, 10)}/${event.id[0]}.jsonl`;

const linesOf = (data: Buffer | undefined) =>
	data
		? data
				.toString()
				.split("\n")
				.filter((line) => line !== "")
		: [];
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type TreeEntry = { mode: string; oid: string };
function readTree(data: Buffer | undefined, oidLength: number) {
	const entries = new Map<string, TreeEntry>();
	for (let at = 0; data && at < data.length; ) {
		const space = data.indexOf(32, at);
		const end = data.indexOf(0, space);
		const next = end + 1 + oidLength / 2;
		entries.set(data.toString("utf8", space + 1, end), {
			mode: data.toString("latin1", at, space),
			oid: data.toString("hex", end + 1, next),
		});
		at = next;
	}
	return entries;
}

// --- The index ---

/** Raise it when SCHEMA or add() changes: an index with another number is thrown away and built again. */
const VERSION = 1;
const SCHEMA = `
	CREATE TABLE meta (tip TEXT NOT NULL, built TEXT NOT NULL) STRICT;
	CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, t TEXT NOT NULL, json TEXT NOT NULL) STRICT;
	CREATE TABLE damaged (path TEXT NOT NULL, reason TEXT NOT NULL, line TEXT NOT NULL, PRIMARY KEY (path, line)) STRICT;
`;

/** Puts an event into the index. The caller has checked it, and has a transaction open. */
function add(db: DatabaseSync, events: Iterable<Event>) {
	const insert = db.prepare("INSERT OR IGNORE INTO events (id, t, json) VALUES (?, ?, ?)");
	for (const event of events) insert.run(event.id, event.t, JSON.stringify(event));
}

function openIndex(folder: string): DatabaseSync {
	const path = join(folder, "index.db");
	const start = (path: string) => {
		const db = new DatabaseSync(path);
		try {
			db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
			transaction(db, () => {
				if (db.prepare("PRAGMA user_version").get()?.user_version === VERSION) return;
				clear(db);
			});
			db.prepare("SELECT count(*) FROM damaged").get();
			return db;
		} catch (error) {
			db.close();
			throw error;
		}
	};
	try {
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		return start(path);
	} catch (error) {
		const { errcode, code } = error as { errcode?: number; code?: string };
		// A folder we may only read: work from memory.
		if ([8, 14].includes((errcode ?? 0) & 255) || code === "EACCES" || code === "EROFS")
			return start(":memory:");
		// Damaged (11) or not a database (26). Everything in it is in git too.
		if (![11, 26].includes((errcode ?? 0) & 255)) throw error;
		for (const end of ["", "-wal", "-shm"]) rmSync(path + end, { force: true });
		return start(path);
	}
}

/** Empties the index, whatever version made it. */
function clear(db: DatabaseSync) {
	const tables = db
		.prepare(
			"SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC",
		)
		.all() as { name: string }[];
	for (const { name } of tables) db.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
	db.exec(SCHEMA);
	db.prepare("INSERT INTO meta (tip, built) VALUES ('', ?)").run(randomBytes(8).toString("hex"));
	db.exec(`PRAGMA user_version = ${VERSION}`);
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = work();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

// --- The log ---

/** How long to keep trying when others write at the same time. */
const PATIENCE = 30_000;
const POLL = 1000;

/** The append-only log of a repository, on its own ref. The working tree, the index and HEAD are never touched. */
export class Log {
	readonly #git: Git;
	readonly #folder: string;
	/** Derived from the log. Read from it after `await tip()`; only add() writes to it. */
	readonly db: DatabaseSync;
	#cache = { built: "", seq: 0, byId: new Map<Id, Event>(), sorted: [] as Event[] };
	#turn: Promise<unknown> = Promise.resolve();
	#catchingUp: Promise<string> | null = null;
	#listeners = new Set<() => void>();
	#timer: NodeJS.Timeout | null = null;
	/** The tip that the listeners know about. */
	#told: string | null = null;
	#closed = false;

	private constructor(git: Git) {
		this.#git = git;
		this.#folder = join(git.common, "crosstie");
		this.db = openIndex(this.#folder);
	}

	static async open(git: Git): Promise<Log> {
		const log = new Log(git);
		try {
			await log.tip();
			return log;
		} catch (error) {
			log.close();
			throw error;
		}
	}

	// Reading

	/** Brings the index up to date with the ref, and gives the log's commit, or null when nothing was ever kept. */
	async tip(): Promise<string | null> {
		// Whoever asks while we read may ask because of a newer event, so they wait for a round of their own.
		const running = this.#catchingUp;
		if (running) await running.catch(() => {});
		this.#catchingUp ??= this.#catchUp().finally(() => {
			this.#catchingUp = null;
		});
		return (await this.#catchingUp) || null;
	}

	/** All events we understand, by time and then id. Shared by all callers: don't change it. */
	async events(): Promise<readonly Event[]> {
		await this.tip();
		return this.#load().sorted;
	}
	async get(id: Id): Promise<Event | null> {
		await this.tip();
		return this.#load().byId.get(id) ?? null;
	}
	/** Lines that were skipped, and why. */
	async damaged(): Promise<Damaged[]> {
		await this.tip();
		return this.db.prepare("SELECT path, reason, line FROM damaged ORDER BY path, line").all() as Damaged[];
	}

	#load() {
		const { built } = this.db.prepare("SELECT built FROM meta").get() as { built: string };
		if (this.#cache.built !== built) this.#cache = { built, seq: 0, byId: new Map(), sorted: [] };
		const cache = this.#cache;
		const rows = this.db
			.prepare("SELECT seq, t, json FROM events WHERE seq > ? ORDER BY seq")
			.all(cache.seq) as { seq: number; t: string; json: string }[];
		if (!rows.length) return cache;
		cache.seq = rows.at(-1)!.seq;
		for (const row of rows) {
			// Kept for a version that knows them.
			if (!TYPES.includes(row.t)) continue;
			const event = JSON.parse(row.json) as Event;
			cache.byId.set(event.id, event);
		}
		cache.sorted = [...cache.byId.values()].sort((a, b) => byText(a.on, b.on) || byText(a.id, b.id));
		return cache;
	}

	async #ref(): Promise<string> {
		return (await this.#git.info(REF))?.oid ?? "";
	}

	async #catchUp(): Promise<string> {
		for (;;) {
			const tip = await this.#ref();
			const from = this.#indexed();
			if (tip === from) return tip;
			// The log only grows. If lines are gone, or the old commit is, the ref was replaced: start over.
			let change = from && tip ? await this.#difference(from, tip).catch(() => null) : null;
			const fresh = !change || change.gone.length > 0;
			if (fresh) change = await this.#difference("", tip);

			const events: Event[] = [];
			const damaged: Damaged[] = [];
			let read = 0;
			for (const [path, lines] of change!.added) {
				for (const line of lines) {
					const result = parse(line);
					if ("event" in result) events.push(result.event);
					else damaged.push({ path, reason: result.reason, line: line.slice(0, 500) });
					// Others in this process get their turn during a long read.
					if (++read % 1000 === 0) await sleep(0);
				}
			}
			if (this.#closed) throw new Error("The log was closed.");
			this.#store(from, tip, events, damaged, fresh);
		}
	}

	#indexed(): string {
		if (this.#closed) throw new Error("The log was closed.");
		return (this.db.prepare("SELECT tip FROM meta").get() as { tip: string }).tip;
	}

	/** Moves the index from one commit to the next, unless another process has moved it meanwhile. */
	#store(from: string, tip: string, events: Event[], damaged: Damaged[], fresh: boolean) {
		transaction(this.db, () => {
			if (this.#indexed() !== from) return;
			if (fresh) clear(this.db);
			add(this.db, events);
			const report = this.db.prepare("INSERT OR IGNORE INTO damaged (path, reason, line) VALUES (?, ?, ?)");
			for (const { path, reason, line } of damaged) report.run(path, reason, line);
			this.db.prepare("UPDATE meta SET tip = ?").run(tip);
		});
	}

	/** The files that differ between two commits of the log, line by line. No commit counts as an empty log. */
	async #difference(from: string, to: string) {
		const added = new Map<string, string[]>();
		const gone: string[] = [];
		if (from === to) return { added, gone };
		// Every repository knows the empty tree.
		const nothing =
			(from || to).length === 40
				? "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
				: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";
		const args = ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff"];
		const raw = await this.#git.run([...args, from || nothing, to || nothing]);
		const parts = raw.split("\0");
		const reads: Promise<void>[] = [];
		for (let i = 0; i + 1 < parts.length; i += 2) {
			const path = parts[i + 1]!;
			const [oldMode = "", newMode = "", oldOid = "", newOid = ""] = parts[i]!.slice(1).split(" ");
			// Someone else's log may hold anything. Only plain files with our names count.
			if (!FILE.test(path)) continue;
			const read = async (mode: string, oid: string) =>
				mode === "100644" ? linesOf((await this.#git.read(oid))?.data) : [];
			reads.push(
				Promise.all([read(oldMode, oldOid), read(newMode, newOid)]).then(([before, after]) => {
					const had = new Set(before);
					const has = new Set(after);
					const more = [...has].filter((line) => !had.has(line));
					if (more.length) added.set(path, more);
					for (const line of had) if (!has.has(line)) gone.push(line);
				}),
			);
		}
		await Promise.all(reads);
		return { added, gone };
	}

	// Writing

	/** Adds events. They are safe in git when this resolves, whoever else is writing. */
	async append(events: NewEvent[]): Promise<Event[]> {
		const lines = new Map<string, string[]>();
		const complete = events.map((event) => {
			// Through text once, so that what we give back is what everyone will read.
			const { id: _, ...fields } = JSON.parse(canonical(event)) as Event;
			const sealed = { ...fields, id: idOf(fields) } as Event;
			const reason = wrong(sealed);
			if (reason) throw new Error(`This event can't be kept: ${reason}.`);
			const line = canonical(sealed);
			if (line.length > MAX_LINE) throw new Error("This event can't be kept: it is too long.");
			const file = fileOf(sealed);
			const held = lines.get(file);
			if (held) held.push(line);
			else lines.set(file, [line]);
			return sealed;
		});
		if (!events.length) return [];
		await this.#exclusive(() =>
			this.#retry(async () => {
				const tip = await this.#ref();
				const commit = await this.#commit(tip, lines, [tip], `Add ${count(complete.length, "event")}`);
				if (commit === tip) return true;
				if (!(await this.#move(tip, commit))) return false;
				// The usual case: nobody else wrote, and the index can follow without asking git.
				if (this.#indexed() === tip) this.#store(tip, commit, complete, [], false);
				this.#tell(commit);
				await this.#tidy(complete.length);
				return true;
			}),
		);
		return complete;
	}

	/** Writes a commit that has these lines too. Gives the tip itself when it has them all. */
	async #commit(tip: string, lines: Map<string, string[]>, parents: string[], message: string) {
		const contents = new Map<string, string>();
		await Promise.all(
			[...lines].map(async ([path, more]) => {
				const old = tip ? linesOf((await this.#git.read(`${tip}:${path}`))?.data) : [];
				const all = new Set([...old, ...more]);
				if (all.size > new Set(old).size) contents.set(path, `${[...all].sort(byText).join("\n")}\n`);
			}),
		);
		const before = tip ? (await this.#git.info(`${tip}^{tree}`))!.oid : "";
		const tree = contents.size || !tip ? await this.#tree(tip, await this.#blobs(contents)) : before;
		if (tree === before && parents.every((parent) => parent === tip)) return tip;
		const name = { NAME: "Crosstie", EMAIL: "crosstie@localhost" };
		const env = Object.fromEntries(
			["AUTHOR", "COMMITTER"].flatMap((who) =>
				Object.entries(name).map(([key, value]) => [`GIT_${who}_${key}`, value]),
			),
		);
		const from = parents.filter((parent) => parent !== "").flatMap((parent) => ["-p", parent]);
		const commit = await this.#git.run(["commit-tree", "--no-gpg-sign", ...from, "-m", message, tree], {
			env,
		});
		return commit.trim();
	}

	/** Writes files into git, all with one process. */
	async #blobs(contents: Map<string, string>): Promise<Map<string, string>> {
		const paths = [...contents.keys()];
		if (paths.length === 1) {
			const input = contents.get(paths[0]!)!;
			const oid = await this.#git.run(["hash-object", "-w", "--no-filters", "--stdin"], { input });
			return new Map([[paths[0]!, oid.trim()]]);
		}
		const folder = mkdtempSync(join(this.#folder, "new-"));
		try {
			for (const [i, path] of paths.entries()) writeFileSync(join(folder, String(i)), contents.get(path)!);
			const oids = await this.#git.run(["hash-object", "-w", "--no-filters", "--stdin-paths"], {
				cwd: folder,
				input: paths.map((_, i) => `${i}\n`).join(""),
			});
			return new Map(oids.split("\n").flatMap((oid, i) => (paths[i] ? [[paths[i], oid]] : [])));
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}

	/** The tree of `tip` with these files changed: days first, then months, then the top. */
	async #tree(tip: string, files: Map<string, string>): Promise<string> {
		let changed = new Map([...files].map(([path, oid]) => [path, { mode: "100644", oid }]));
		for (let depth = 3; depth > 0; depth--) {
			const folders = new Map<string, Map<string, TreeEntry>>();
			for (const [path, entry] of changed) {
				const slash = path.lastIndexOf("/");
				const folder = path.slice(0, Math.max(slash, 0));
				if (!folders.has(folder)) folders.set(folder, new Map());
				folders.get(folder)!.set(path.slice(slash + 1), entry);
			}
			const inputs = await Promise.all(
				[...folders].map(async ([folder, entries]) => {
					const old = tip ? await this.#git.read(`${tip}:${folder}`) : null;
					const all = readTree(old?.type === "tree" ? old.data : undefined, tip.length);
					for (const [name, entry] of entries) all.set(name, entry);
					return [...all]
						.map(
							([name, { mode, oid }]) =>
								`${mode.padStart(6, "0")} ${mode === "40000" ? "tree" : mode === "160000" ? "commit" : "blob"} ${oid}\t${name}\0`,
						)
						.join("");
				}),
			);
			const oids = (await this.#git.run(["mktree", "-z", "--batch"], { input: inputs.join("\0") })).split(
				"\n",
			);
			changed = new Map([...folders.keys()].map((folder, i) => [folder, { mode: "40000", oid: oids[i]! }]));
		}
		return changed.get("")!.oid;
	}

	/** Moves the ref if it still is where we saw it. */
	async #move(from: string, to: string): Promise<boolean> {
		try {
			await this.#git.run([
				...["-c", "core.hooksPath=/dev/null"],
				...["update-ref", "--no-deref", "-m", "crosstie", REF, to, from],
			]);
			return true;
		} catch (error) {
			if (error instanceof GitError && /cannot lock ref|unable to (lock|create)/i.test(error.stderr)) {
				if (!/permission denied|read-only|no space/i.test(error.stderr)) return false;
			}
			throw error;
		}
	}

	/** One at a time in this process. Between processes, #move decides. */
	#exclusive<T>(work: () => Promise<T>): Promise<T> {
		const result = this.#turn.then(work);
		this.#turn = result.catch(() => {});
		return result;
	}

	async #retry(attempt: () => Promise<boolean>) {
		const start = Date.now();
		for (let tries = 0; !(await attempt()); tries++) {
			if (Date.now() - start > PATIENCE) {
				throw new Error(
					`Couldn't write to ${REF}: others kept writing, or a program that stopped left ${REF}.lock in ${this.#git.common}.`,
				);
			}
			await sleep(Math.random() * Math.min(500, 20 * 2 ** tries));
		}
	}

	/** Each append leaves a few loose objects. Now and then git may pack them, by its own rules and settings. */
	async #tidy(added: number) {
		const { total } = this.db.prepare("SELECT count(*) AS total FROM events").get() as { total: number };
		if (Math.floor(total / 200) === Math.floor((total - added) / 200)) return;
		await this.#git.run(["gc", "--auto", "--quiet"]).catch(() => {});
	}

	// Sharing

	/** Exchanges events with a remote. Nothing is lost on either side, whoever pushes at the same time. */
	async sync(remote?: string): Promise<{ sent: number; got: number }> {
		const to = remote ?? (await this.#remote());
		if (!to || to.startsWith("-")) throw new Error("This isn't the name or address of a remote.");
		return this.#exclusive(async () => {
			let got = 0;
			let sent = 0;
			await this.#retry(async () => {
				const theirs = await this.#fetch(to);
				let ours = "";
				await this.#retry(async () => {
					ours = await this.#ref();
					if (!theirs || theirs === ours) return true;
					const { added } = await this.#difference(ours, theirs);
					const next = await this.#merge(ours, theirs, added);
					if (next !== ours && !(await this.#move(ours, next))) return false;
					if (next !== ours) this.#tell(next);
					ours = next;
					for (const lines of added.values()) got += lines.length;
					return true;
				});
				if (ours === theirs) return true;
				const { added } = await this.#difference(theirs, ours);
				sent = [...added.values()].reduce((sum, lines) => sum + lines.length, 0);
				try {
					await this.#git.run([
						...["-c", "core.hooksPath=/dev/null", "-c", "push.gpgSign=false", "push", "--quiet"],
						...["--no-follow-tags", "--recurse-submodules=no", "--", to, `${ours}:${REF}`],
					]);
					return true;
				} catch (error) {
					// Someone pushed between our look and our push. Anything else is a real refusal.
					if ((await this.#look(to)) !== theirs) return false;
					if (/cannot lock ref|failed to update ref/i.test((error as GitError).stderr ?? "")) return false;
					throw error;
				}
			});
			return { sent, got };
		});
	}

	/** One log with everything from both. */
	async #merge(ours: string, theirs: string, added: Map<string, string[]>): Promise<string> {
		if (!ours) return theirs;
		if (await this.#follows(theirs, ours)) {
			// A commit on top of ours may still have dropped lines. Then we keep them.
			const { gone } = await this.#difference(ours, theirs);
			if (!gone.length) return theirs;
		} else if (added.size === 0 && (await this.#follows(ours, theirs))) return ours;
		return this.#commit(ours, added, [ours, theirs], "Join two logs");
	}
	#follows(commit: string, earlier: string): Promise<boolean> {
		return this.#git.run(["merge-base", "--is-ancestor", earlier, commit]).then(
			() => true,
			(error: GitError) => {
				if (error.code === 1) return false;
				throw error;
			},
		);
	}

	async #remote(): Promise<string> {
		const config = (key: string) =>
			this.#git.run(["config", "--get", key]).then(
				(value) => value.trim(),
				() => "",
			);
		const branch = await this.#git.run(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
		const own = branch && (await config(`branch.${branch.trim()}.remote`));
		if (own && own !== ".") return own;
		const all = (await this.#git.run(["remote"])).split("\n").filter(Boolean);
		if (all.includes("origin")) return "origin";
		if (all.length === 1) return all[0]!;
		throw new Error(
			all.length ? `Say which remote: ${all.join(", ")}.` : "This repository has no remote to sync with.",
		);
	}

	/** The remote's log, or "" when it has none. */
	async #look(remote: string): Promise<string> {
		const found = await this.#git.run(["ls-remote", "--", remote, REF]);
		return (
			found
				.split("\n")
				.find((line) => line.endsWith(`\t${REF}`))
				?.split("\t")[0] ?? ""
		);
	}
	async #fetch(remote: string): Promise<string> {
		if (!(await this.#look(remote))) return "";
		// A name of its own, so two processes that sync don't get in each other's way.
		const ref = `refs/crosstie/incoming/${randomBytes(8).toString("hex")}`;
		try {
			await this.#git.run([
				...["-c", "core.hooksPath=/dev/null", "fetch", "--quiet", "--no-tags", "--no-prune"],
				// In a partial clone, git would leave the content out and ask the remote for each file later.
				"--no-filter",
				...["--no-write-fetch-head", "--recurse-submodules=no", "--", remote, `+${REF}:${ref}`],
			]);
			const found = await this.#git.info(`${ref}^{commit}`);
			if (!found) throw new Error(`${REF} on the remote isn't a log.`);
			return found.oid;
		} finally {
			await this.#git.run(["-c", "core.hooksPath=/dev/null", "update-ref", "-d", ref]).catch(() => {});
		}
	}

	// Watching

	/** Calls the listener when events were added, by this process or another. */
	watch(listener: () => void): () => void {
		const mine = () => listener();
		this.#listeners.add(mine);
		if (!this.#timer) {
			this.#told = this.#indexed();
			// Asking git's open process is cheap, and works however git keeps its refs.
			const look = async () => {
				try {
					this.#tell(await this.#ref());
				} catch {
					// Git was busy or the repository is gone. We look again.
				}
				if (this.#timer) this.#timer = setTimeout(look, POLL).unref();
			};
			this.#timer = setTimeout(look, POLL).unref();
		}
		return () => {
			this.#listeners.delete(mine);
			if (this.#listeners.size === 0) this.#stop();
		};
	}
	#stop() {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}
	#tell(tip: string) {
		if (!this.#timer || tip === this.#told) return;
		this.#told = tip;
		for (const listener of [...this.#listeners]) queueMicrotask(listener);
	}

	/** Lets go of the index. The Git it was opened with stays open. */
	close() {
		if (this.#closed) return;
		this.#closed = true;
		this.#stop();
		this.#listeners.clear();
		this.db.close();
	}
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
