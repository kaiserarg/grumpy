// Where everything is kept: one SQLite file per machine, for all projects and all agents. It isn't in git, because
// what a team decided doesn't belong to a branch, to one repository, or to everyone who can clone that.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Damaged, idOf, type NewEvent, parse } from "./events.ts";
import type { Git } from "./git.ts";
import type { Event, Id } from "./types.ts";

/** The folder it is in. CROSSTIE_HOME puts it elsewhere. */
export const home = () => process.env.CROSSTIE_HOME || join(homedir(), ".crosstie");

const VERSION = 1;
const SCHEMA = `
	CREATE TABLE projects (
		id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		-- Goes up when events come in with an old number: then whoever counts on from the last one has to start over.
		epoch INTEGER NOT NULL DEFAULT 0
	) STRICT;
	CREATE TABLE repos (
		id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects, name TEXT NOT NULL, path TEXT NOT NULL,
		-- The log that an older Crosstie kept in git, as far as it was taken over.
		imported TEXT NOT NULL DEFAULT ''
	) STRICT;
	-- What a repository goes by: its folder, and where it was cloned from. It keeps its id when it gets a new remote.
	CREATE TABLE keys (key TEXT PRIMARY KEY, repo TEXT NOT NULL REFERENCES repos) STRICT;
	CREATE TABLE events (
		seq INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects, id TEXT NOT NULL,
		repo TEXT, t TEXT NOT NULL, slot TEXT, scope TEXT, json TEXT NOT NULL, UNIQUE (project, id)
	) STRICT;
	CREATE INDEX events_seq ON events (project, seq);
	CREATE INDEX events_slot ON events (project, slot, seq) WHERE slot IS NOT NULL;
`;
/** Where an older Crosstie kept its log, in git. */
export const REF = "refs/crosstie/log";
const FILE = /^\d{4}-\d\d\/\d\d\/[a-z2-7]\.jsonl$/;
const POLL = 1000;

export type Repo = { id: string; name: string; path: string };
export type Project = { name: string; pieces: number; repos: Repo[] };

function connect(): DatabaseSync {
	const folder = home();
	const path = join(folder, "crosstie.db");
	try {
		// Decisions aren't for everyone who has an account on this machine.
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const db = new DatabaseSync(path);
		db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
		transaction(db, () => {
			const version = db.prepare("PRAGMA user_version").get()?.user_version as number;
			if (version > VERSION) throw new Error("A newer Crosstie wrote it. Update this one.");
			if (version === 0) db.exec(`${SCHEMA} PRAGMA user_version = ${VERSION}`);
		});
		return db;
	} catch (error) {
		throw new Error(`Crosstie can't use its database, ${path}. ${(error as Error).message}`);
	}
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

/** In the .git folder, so a repository that is moved or copied is still known without having a remote. */
const MARK = join("crosstie", "id");
/** What tells a repository from others: its mark, its folder, and where it was cloned from, so all clones of it count as one. */
async function keysOf(git: Git): Promise<string[]> {
	const origin = await git.run(["config", "--get", "remote.origin.url"]).catch(() => "");
	// The same place over https, ssh and git@: without who asks, and never with a password.
	const plain = origin
		.trim()
		.replace(/^[a-z+]+:\/\//i, "")
		.replace(/^[^/@]*@/, "")
		.replace(/^([^/:]+):(?!\d+\/)/, "$1/")
		.replace(/(?:\.git)?\/*$/, "");
	let mark = "";
	try {
		mark = readFileSync(join(git.common, MARK), "utf8").trim();
	} catch {
		// Nothing was ever kept about it, or not since it got one.
	}
	return [mark, git.common, plain].filter(Boolean);
}

/** The first key counts most: this very repository. */
function find(db: DatabaseSync, keys: string[]) {
	const ask = db.prepare(
		"SELECT r.id, r.name, r.path, p.name AS project FROM keys k JOIN repos r ON r.id = k.repo JOIN projects p ON p.id = r.project WHERE k.key = ?",
	);
	for (const key of keys) {
		const found = ask.get(key) as (Repo & { project: string }) | undefined;
		if (found) return found;
	}
}

type Row = { seq: number; repo: string | null; json: string };

/** The part of the database that is about one project. */
export class Ledger {
	readonly #db: DatabaseSync;
	/** The repository we are in, if any. */
	readonly repo: Repo | null;
	#name: string;
	#id: number | null = null;
	#cache = { epoch: -1, seq: 0, byId: new Map<Id, Event>(), sorted: [] as Event[] };
	#listeners = new Set<() => void>();
	#timer: NodeJS.Timeout | null = null;
	#told = "";
	#closed = false;

	readonly #keys: string[];
	readonly #folder: string;

	private constructor(db: DatabaseSync, name: string, repo: Repo | null, keys: string[] = [], folder = "") {
		this.#folder = folder;
		this.#keys = keys;
		this.#db = db;
		this.#name = name;
		this.repo = repo;
	}

	/** Nothing is written until there is something to keep. */
	static async open(git: Git | null, project = ""): Promise<Ledger> {
		const db = connect();
		try {
			if (!git) {
				if (!project) throw new Error("Say which project, or go to a folder that belongs to one.");
				return new Ledger(db, nameOf(project), null);
			}
			const keys = await keysOf(git);
			const known = find(db, keys);
			const id = known?.id ?? keys.at(-1)!;
			const name = basename(id.replace(/\/\.git$/, "")).replace(/\.git$/, "") || "project";
			const repo = { id, name, path: git.root };
			const ledger = new Ledger(db, known?.project ?? free(db, name), repo, keys, git.common);
			if (known) {
				if (!existsSync(known.path)) db.prepare("UPDATE repos SET path = ? WHERE id = ?").run(git.root, id);
				ledger.#note();
			}
			await ledger.#takeOver(git);
			return ledger;
		} catch (error) {
			db.close();
			throw error;
		}
	}

	get project() {
		return this.#name;
	}
	#project(): { id: number; epoch: number } | null {
		// By repository: someone may have moved it to another project since.
		const row = this.repo
			? this.#db
					.prepare(
						"SELECT p.id, p.name, p.epoch FROM repos r JOIN projects p ON p.id = r.project WHERE r.id = ?",
					)
					.get(this.repo.id)
			: this.#db.prepare("SELECT id, name, epoch FROM projects WHERE name = ?").get(this.#name);
		if (!row) return null;
		this.#name = row.name as string;
		if (this.#id !== row.id) this.#cache.epoch = -1;
		this.#id = row.id as number;
		return row as { id: number; epoch: number };
	}
	/** Only inside a transaction. */
	#ensure(): number {
		const there = this.#project();
		if (there) return there.id;
		// Another folder of that name may have become a project since we were opened, and isn't ours.
		if (this.repo) this.#name = free(this.#db, this.repo.name);
		this.#db.prepare("INSERT OR IGNORE INTO projects (name) VALUES (?)").run(this.#name);
		const { id } = this.#db.prepare("SELECT id FROM projects WHERE name = ?").get(this.#name) as {
			id: number;
		};
		if (this.repo) {
			this.#db
				.prepare("INSERT INTO repos (id, project, name, path) VALUES (?, ?, ?, ?)")
				.run(this.repo.id, id, this.repo.name, this.repo.path);
			this.#note();
		}
		return id;
	}
	/** Notes what this repository goes by, where that is new. */
	#note() {
		const known = this.#db.prepare("SELECT 1 FROM keys WHERE key = ?");
		const { id } = this.repo!;
		if (this.#keys[0] !== id || !existsSync(join(this.#folder, MARK)))
			try {
				mkdirSync(join(this.#folder, "crosstie"), { recursive: true, mode: 0o700 });
				writeFileSync(join(this.#folder, MARK), `${id}\n`);
			} catch {
				// A folder we may only read. Then it is known by where it is.
			}
		for (const key of new Set([id, ...this.#keys]))
			if (!known.get(key))
				this.#db.prepare("INSERT OR IGNORE INTO keys (key, repo) VALUES (?, ?)").run(key, this.repo!.id);
	}
	repos(): Repo[] {
		const project = this.#project();
		if (!project) return this.repo ? [this.repo] : [];
		return this.#db
			.prepare("SELECT id, name, path FROM repos WHERE project = ? ORDER BY name, id")
			.all(project.id) as Repo[];
	}

	/** All events, by time and then id. Shared by all callers: don't change it. */
	async events(): Promise<readonly Event[]> {
		const project = this.#project();
		if (!project) return this.#cache.sorted;
		if (this.#cache.epoch !== project.epoch)
			this.#cache = { epoch: project.epoch, seq: 0, byId: new Map(), sorted: [] };
		const cache = this.#cache;
		const rows = this.#db
			.prepare("SELECT seq, repo, json FROM events WHERE project = ? AND seq > ? ORDER BY seq")
			.all(project.id, cache.seq) as Row[];
		if (!rows.length) return cache.sorted;
		for (const { seq, repo, json } of rows) {
			const event = JSON.parse(json) as Event;
			cache.byId.set(event.id, repo === null ? event : { ...event, repo });
			cache.seq = seq;
		}
		// A new list: who has the old one can see that something came.
		cache.sorted = [...cache.byId.values()].sort((a, b) =>
			a.on < b.on ? -1 : a.on > b.on ? 1 : a.id < b.id ? -1 : 1,
		);
		return cache.sorted;
	}
	/** The number of the last event that events() gave. */
	get seen(): number {
		return this.#cache.seq;
	}

	/**
	 * Keeps events. With `unless`, only if nobody answered that subject since event number `since`: then it gives null
	 * and has written nothing. Two agents can't both settle one question.
	 */
	async append(events: NewEvent[], unless?: { slot: string; since: number }): Promise<Event[] | null> {
		const ready = events.map((event) => {
			const { repo, ...said } = event as Event;
			const id = idOf(said);
			const json = JSON.stringify({ ...said, id });
			const read = parse(json);
			if ("reason" in read) throw new Error(`This can't be kept: ${read.reason}.`);
			return { event: { ...read.event, ...(repo && { repo }) } as Event, json };
		});
		const done = transaction(this.#db, () => {
			const project = this.#ensure();
			if (
				unless &&
				this.#db
					.prepare("SELECT 1 FROM events WHERE project = ? AND slot = ? AND scope = 'project' AND seq > ?")
					.get(project, unless.slot, unless.since)
			)
				return false;
			for (const { event, json } of ready) this.#insert(project, event, json);
			return true;
		});
		if (!done) return null;
		this.#tell();
		return ready.map(({ event }) => event);
	}
	#insert(project: number, event: Event, json: string) {
		const { slot = null, scope = null } = event.t === "piece" ? event : {};
		return this.#db
			.prepare(
				"INSERT OR IGNORE INTO events (project, id, repo, t, slot, scope, json) VALUES (?, ?, ?, ?, ?, ?, ?)",
			)
			.run(project, event.id, event.repo ?? null, event.t, slot, scope, json).changes;
	}

	/** An older Crosstie kept its log in git. What is there is taken over, also when it grew since the last time. */
	async #takeOver(git: Git) {
		const tip = await git.info(REF);
		if (tip?.type !== "commit") return;
		const taken = this.#db.prepare("SELECT imported FROM repos WHERE id = ?").get(this.repo!.id)?.imported;
		if (taken === tip.oid) return;
		const lines: string[] = [];
		for (const path of (await git.run(["ls-tree", "-r", "-z", "--name-only", tip.oid])).split("\0"))
			if (FILE.test(path))
				lines.push(...((await git.read(`${tip.oid}:${path}`))?.data.toString() ?? "").split("\n"));
		this.#take(lines, this.repo!.id);
		this.#db.prepare("UPDATE repos SET imported = ? WHERE id = ?").run(tip.oid, this.repo!.id);
	}
	#take(lines: string[], repo?: string): { got: number; damaged: Damaged[] } {
		const damaged: Damaged[] = [];
		const events: Event[] = [];
		for (const line of lines) {
			if (!line.trim()) continue;
			const read = parse(line);
			if ("reason" in read) damaged.push({ path: "", reason: read.reason, line });
			else events.push(read.event);
		}
		const got = transaction(this.#db, () => {
			const project = this.#ensure();
			let got = 0;
			for (const event of events) {
				const { repo: own, ...said } = event;
				const where = own ?? (event.t === "piece" && event.scope ? undefined : repo);
				got += Number(this.#insert(project, { ...event, repo: where }, JSON.stringify(said)));
			}
			return got;
		});
		if (got) this.#tell();
		return { got, damaged };
	}

	/** One line of JSON per event, to keep a copy or take it to another machine. */
	async lines(): Promise<string[]> {
		return (await this.events()).map((event) => JSON.stringify(event));
	}
	/** Adds what such a copy has and this project hasn't. Without a repository named, code is that of this one. */
	import(lines: string[]) {
		return this.#take(lines, this.repo?.id);
	}

	/** Moves this repository, and what is known about it, to another project. */
	join(project: string) {
		if (!this.repo) throw new Error("There is no repository here to move.");
		const name = nameOf(project);
		transaction(this.#db, () => {
			const from = this.#ensure();
			this.#db.prepare("INSERT OR IGNORE INTO projects (name) VALUES (?)").run(name);
			const { id: to } = this.#db.prepare("SELECT id FROM projects WHERE name = ?").get(name) as {
				id: number;
			};
			if (from === to) return;
			this.#db.prepare("UPDATE repos SET project = ? WHERE id = ?").run(to, this.repo!.id);
			const left = this.#db.prepare("SELECT 1 FROM repos WHERE project = ?").get(from);
			// The last one takes the project's own decisions along. Otherwise they stay where they were made.
			const which = left ? "project = ? AND repo = ?" : "project = ?";
			const values = left ? [from, this.repo!.id] : [from];
			this.#db.prepare(`UPDATE OR IGNORE events SET project = ? WHERE ${which}`).run(to, ...values);
			this.#db.prepare(`DELETE FROM events WHERE ${which}`).run(...values);
			this.#db.prepare("UPDATE projects SET epoch = epoch + 1 WHERE id IN (?, ?)").run(from, to);
			if (!left) this.#db.prepare("DELETE FROM projects WHERE id = ?").run(from);
		});
		this.#project();
		this.#tell();
	}

	/** Tells when events were added, by this process or another. */
	watch(listener: () => void): () => void {
		const mine = () => listener();
		this.#listeners.add(mine);
		if (!this.#timer) {
			this.#told = this.#mark();
			const look = () => {
				try {
					this.#tell();
				} catch {
					// Someone had the database for long. We look again.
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
	#mark(): string {
		const project = this.#project();
		if (!project) return "";
		const last = this.#db.prepare("SELECT max(seq) AS seq FROM events WHERE project = ?").get(project.id);
		return `${project.id} ${project.epoch} ${last?.seq ?? 0}`;
	}
	#stop() {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}
	#tell() {
		if (!this.#timer) return;
		const mark = this.#mark();
		if (mark === this.#told) return;
		this.#told = mark;
		for (const listener of [...this.#listeners]) queueMicrotask(listener);
	}

	close() {
		if (this.#closed) return;
		this.#closed = true;
		this.#stop();
		this.#listeners.clear();
		this.#db.close();
	}
}

function nameOf(text: string): string {
	const name = text.trim();
	if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name))
		throw new Error("A project's name has letters, digits, spaces, dots and dashes, and at most 80 of them.");
	return name;
}
/** Two folders called "web" are two projects, until someone joins them. */
function free(db: DatabaseSync, wanted: string): string {
	const name =
		wanted
			.replace(/[^\p{L}\p{N} ._-]+/gu, "-")
			.replace(/^[^\p{L}\p{N}]+/u, "")
			.slice(0, 60) || "project";
	const taken = db.prepare("SELECT 1 FROM projects WHERE name = ?");
	for (let i = 1; ; i++) {
		const next = i === 1 ? name : `${name}-${i}`;
		if (!taken.get(next)) return next;
	}
}

/** The project that a repository belongs to, if it is in one. */
export async function projectOf(git: Git): Promise<string | null> {
	const keys = await keysOf(git);
	if (!existsSync(join(home(), "crosstie.db"))) return null;
	const db = connect();
	try {
		return find(db, keys)?.project ?? null;
	} finally {
		db.close();
	}
}

/** Every project there is on this machine. */
export function projects(): Project[] {
	if (!existsSync(join(home(), "crosstie.db"))) return [];
	const db = connect();
	try {
		const repos = db.prepare("SELECT id, name, path FROM repos WHERE project = ? ORDER BY name, id");
		return db
			.prepare(
				"SELECT p.id, p.name, (SELECT count(*) FROM events WHERE project = p.id AND t = 'piece') AS pieces FROM projects p ORDER BY p.name",
			)
			.all()
			.map(({ id, name, pieces }) => ({
				name: name as string,
				pieces: pieces as number,
				repos: repos.all(id as number) as Repo[],
			}));
	} finally {
		db.close();
	}
}
