// What was said about one project: a table of events that is only ever added to. The same on this machine and in the cloud.

import { type Damaged, idOf, type NewEvent, parse } from "./events.ts";
import type { Sql } from "./sql.ts";
import type { Event, Id } from "./types.ts";

export const VERSION = 2;
export const SCHEMA = `
	CREATE TABLE projects (
		id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		-- Goes up when events come in with an old number: then whoever counts on from the last one has to start over.
		epoch INTEGER NOT NULL DEFAULT 0
	) STRICT;
	CREATE TABLE repos (
		id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects, name TEXT NOT NULL,
		-- Empty when it isn't on this machine.
		path TEXT NOT NULL,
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
/** Version 2: a project that is kept in the cloud as well, how far we have read there, and what it hasn't got yet. */
export const SHARING = `
	CREATE TABLE shared (
		project INTEGER PRIMARY KEY REFERENCES projects, there TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT -1,
		seq INTEGER NOT NULL DEFAULT 0
	) STRICT;
	CREATE TABLE unsent (project INTEGER NOT NULL REFERENCES projects, seq INTEGER NOT NULL, PRIMARY KEY (project, seq))
		STRICT, WITHOUT ROWID;
`;

export type Repo = { id: string; name: string; path: string };
/** Up to where someone had read when they made up their mind. */
export type Read = { here: number; there?: number };
/** Settles a subject, unless someone did since. */
export type Settles = { slot: string; since: Read };
export type Row = { seq: number; repo: string | null; json: string };

/** The part of the database that is about one project. */
export class Log {
	protected readonly sql: Sql;
	/** The repository we are in, if any. */
	readonly repo: Repo | null;
	protected name: string;
	#id: number | null = null;
	#cache = { epoch: -1, seq: 0, byId: new Map<Id, Event>(), sorted: [] as Event[] };

	constructor(sql: Sql, name: string, repo: Repo | null = null) {
		this.sql = sql;
		this.name = name;
		this.repo = repo;
	}

	get project() {
		return this.name;
	}
	/** What a reader has to be told besides what is in here. */
	get notice(): string | null {
		return null;
	}
	protected row(): { id: number; epoch: number } | null {
		// By repository: someone may have moved it to another project since.
		const [row] = this.repo
			? this.sql.all<{ id: number; name: string; epoch: number }>(
					"SELECT p.id, p.name, p.epoch FROM repos r JOIN projects p ON p.id = r.project WHERE r.id = ?",
					this.repo.id,
				)
			: this.sql.all<{ id: number; name: string; epoch: number }>(
					"SELECT id, name, epoch FROM projects WHERE name = ?",
					this.name,
				);
		if (!row) return null;
		this.name = row.name;
		if (this.#id !== row.id) this.#cache.epoch = -1;
		this.#id = row.id;
		return row;
	}
	/** Only inside a transaction. */
	protected ensure(): number {
		const there = this.row();
		if (there) return there.id;
		this.sql.run("INSERT OR IGNORE INTO projects (name) VALUES (?)", this.name);
		return this.sql.all<{ id: number }>("SELECT id FROM projects WHERE name = ?", this.name)[0]!.id;
	}
	repos(): Repo[] {
		const project = this.row();
		if (!project) return this.repo ? [this.repo] : [];
		return this.sql.all<Repo>(
			"SELECT id, name, path FROM repos WHERE project = ? ORDER BY name, id",
			project.id,
		);
	}

	/** All events, by time and then id. Shared by all callers: don't change it. */
	async events(): Promise<readonly Event[]> {
		return this.read();
	}
	protected read(): readonly Event[] {
		const project = this.row();
		if (!project) return this.#cache.sorted;
		if (this.#cache.epoch !== project.epoch)
			this.#cache = { epoch: project.epoch, seq: 0, byId: new Map(), sorted: [] };
		const cache = this.#cache;
		const rows = this.sql.all<Row>(
			"SELECT seq, repo, json FROM events WHERE project = ? AND seq > ? ORDER BY seq",
			project.id,
			cache.seq,
		);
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
	/** How far events() has read. */
	get seen(): Read {
		return { here: this.#cache.seq };
	}

	/** Keeps events. With `unless`, it gives null and writes nothing when somebody answered that subject since. */
	async append(events: NewEvent[], unless?: Settles): Promise<Event[] | null> {
		const ready = events.map(checked);
		if (!this.write(ready, unless)) return null;
		return ready.map(({ event }) => event);
	}
	/** Checked and written in one transaction, so two agents can't both settle one question. */
	protected write(ready: Ready[], unless?: Settles): boolean {
		const done = this.sql.transaction(() => {
			const project = this.ensure();
			if (
				unless &&
				this.sql.all(
					"SELECT 1 FROM events WHERE project = ? AND slot = ? AND scope = 'project' AND seq > ? LIMIT 1",
					project,
					unless.slot,
					unless.since.here,
				).length
			)
				return false;
			for (const { event, json } of ready) this.insert(project, event, json);
			return true;
		});
		if (done) this.told();
		return done;
	}
	protected insert(project: number, event: Event, json: string): boolean {
		const { slot = null, scope = null } = event.t === "piece" ? event : {};
		return (
			this.sql.run(
				"INSERT OR IGNORE INTO events (project, id, repo, t, slot, scope, json) VALUES (?, ?, ?, ?, ?, ?, ?)",
				project,
				event.id,
				event.repo ?? null,
				event.t,
				slot,
				scope,
				json,
			) > 0
		);
	}
	/** For whoever has to tell others that something came. */
	protected told() {}

	/** Adds lines that anyone may have written. What names no repository is about `repo`. */
	protected take(lines: string[], repo?: string): { got: number; damaged: Damaged[] } {
		const { events, damaged } = readLines(lines);
		const got = this.sql.transaction(() => {
			const project = this.ensure();
			let got = 0;
			for (const event of events) {
				const { repo: own, ...said } = event;
				const where = own ?? (event.t === "piece" && event.scope ? undefined : repo);
				got += Number(
					this.insert(project, { ...event, ...(where && { repo: where }) }, JSON.stringify(said)),
				);
			}
			return got;
		});
		if (got) this.told();
		return { got, damaged };
	}

	/** One line of JSON per event, to keep a copy or take it to another machine. */
	async lines(): Promise<string[]> {
		return (await this.events()).map((event) => JSON.stringify(event));
	}
	/** Adds what such a copy has and this project hasn't. Without a repository named, code is that of this one. */
	import(lines: string[]) {
		return this.take(lines, this.repo?.id);
	}

	watch(_listener: () => void): () => void {
		return () => {};
	}
	close() {}
}

export type Ready = { event: Event; json: string };
/** With its id, and only if it could be read again. */
export function checked(given: NewEvent): Ready {
	const { repo, ...said } = given as Event;
	const json = JSON.stringify({ ...said, id: idOf(said) });
	const read = parse(json);
	if ("reason" in read) throw new Error(`This can't be kept: ${read.reason}.`);
	return { event: { ...read.event, ...(repo && { repo }) } as Event, json };
}
export function readLines(lines: string[]): { events: Event[]; damaged: Damaged[] } {
	const damaged: Damaged[] = [];
	const events: Event[] = [];
	for (const line of lines) {
		if (!line.trim()) continue;
		const read = parse(line);
		if ("reason" in read) damaged.push({ path: "", reason: read.reason, line });
		else events.push(read.event);
	}
	return { events, damaged };
}

export function nameOf(text: string): string {
	const name = text.trim();
	if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name))
		throw new Error("A project's name has letters, digits, spaces, dots and dashes, and at most 80 of them.");
	return name;
}
