// Where everything is kept on this machine: one SQLite file for all projects and all agents. It isn't in git, because
// what a team decided doesn't belong to a branch, to one repository, or to everyone who can clone that. A project can
// be kept in the cloud as well: then this is a copy of what is there, and only there is a subject settled.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Away, Cloud, cloudOf } from "./cloud.ts";
import type { NewEvent } from "./events.ts";
import type { Git } from "./git.ts";
import {
	checked,
	Log,
	nameOf,
	type Read,
	type Ready,
	type Repo,
	readLines,
	SCHEMA,
	type Settles,
	SHARING,
	VERSION,
} from "./log.ts";
import { type Sql, sqlite } from "./sql.ts";
import type { Event } from "./types.ts";
import type { News } from "./wire.ts";

export type { Repo } from "./log.ts";

/** The folder it is in. CROSSTIE_HOME puts it elsewhere. */
export const home = () => process.env.CROSSTIE_HOME || join(homedir(), ".crosstie");

/** Where an older Crosstie kept its log, in git. */
export const REF = "refs/crosstie/log";
const FILE = /^\d{4}-\d\d\/\d\d\/[a-z2-7]\.jsonl$/;
const POLL = 1000;
/** For how long what the cloud said last is new enough, for someone who asks, and for a page that is open. */
const NEW = 2000;
const NEW_ENOUGH = 15_000;
/** How long to leave the cloud alone when it didn't answer. */
const REST = 15_000;
/** What is sent at once, so no request is too big. */
const LINES = 500;
const BYTES = 2_000_000;

export type Project = { name: string; pieces: number; repos: Repo[]; shared: string | null };

function connect(): Sql {
	const folder = home();
	const path = join(folder, "crosstie.db");
	try {
		// Decisions aren't for everyone who has an account on this machine.
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const sql = sqlite(path);
		sql.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
		sql.transaction(() => {
			const version = Number(sql.all("PRAGMA user_version")[0]?.user_version);
			if (version > VERSION) throw new Error("A newer Crosstie wrote it. Update this one.");
			if (version < 1) sql.exec(SCHEMA);
			if (version < 2) sql.exec(SHARING);
			if (version < VERSION) sql.exec(`PRAGMA user_version = ${VERSION}`);
		});
		return sql;
	} catch (error) {
		throw new Error(`Crosstie can't use its database, ${path}. ${(error as Error).message}`);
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
function find(sql: Sql, keys: string[]) {
	for (const key of keys) {
		const [found] = sql.all<Repo & { project: string }>(
			"SELECT r.id, r.name, r.path, p.name AS project FROM keys k JOIN repos r ON r.id = k.repo JOIN projects p ON p.id = r.project WHERE k.key = ?",
			key,
		);
		if (found) return found;
	}
}

/** To be settled there, and kept here only if it was. */
type Last = { ready: Ready[]; settles: { slot: string; since: number } };
type Shared = { project: number; there: string; epoch: number; seq: number };

/** A project's log on this machine, and what connects it to a repository and to the cloud. */
export class Ledger extends Log {
	#listeners = new Set<() => void>();
	#timer: NodeJS.Timeout | null = null;
	#last = "";
	#closed = false;
	/** When we last heard from the cloud, when not to ask it again before, and what was wrong. */
	#heard = 0;
	#rest = 0;
	#away: string | null = null;
	#there = 0;
	/** While what the cloud has is written here, it needn't be told of that. */
	#coming = false;
	#queue: Promise<unknown> = Promise.resolve();

	readonly #keys: string[];
	readonly #folder: string;

	private constructor(sql: Sql, name: string, repo: Repo | null, keys: string[] = [], folder = "") {
		super(sql, name, repo);
		this.#folder = folder;
		this.#keys = keys;
	}

	/** Nothing is written until there is something to keep. */
	static async open(git: Git | null, project = ""): Promise<Ledger> {
		const sql = connect();
		try {
			if (!git) {
				if (!project) throw new Error("Say which project, or go to a folder that belongs to one.");
				return new Ledger(sql, nameOf(project), null);
			}
			const keys = await keysOf(git);
			const known = find(sql, keys);
			const id = known?.id ?? keys.at(-1)!;
			const name = basename(id.replace(/\/\.git$/, "")).replace(/\.git$/, "") || "project";
			const repo = { id, name, path: git.root };
			const ledger = new Ledger(sql, known?.project ?? free(sql, name), repo, keys, git.common);
			if (known) {
				if (!existsSync(known.path)) sql.run("UPDATE repos SET path = ? WHERE id = ?", git.root, id);
				ledger.#note();
			}
			await ledger.#takeOver(git);
			return ledger;
		} catch (error) {
			sql.close();
			throw error;
		}
	}

	protected override ensure(): number {
		const there = this.row();
		if (there) return there.id;
		// Another folder of that name may have become a project since we were opened, and isn't ours.
		if (this.repo) this.name = free(this.sql, this.repo.name);
		const id = super.ensure();
		if (this.repo) {
			const { id: repo, name, path } = this.repo;
			this.sql.run("INSERT INTO repos (id, project, name, path) VALUES (?, ?, ?, ?)", repo, id, name, path);
			this.#note();
		}
		return id;
	}
	/** Notes what this repository goes by, where that is new. */
	#note() {
		const { id } = this.repo!;
		if (this.#keys[0] !== id || !existsSync(join(this.#folder, MARK)))
			try {
				mkdirSync(join(this.#folder, "crosstie"), { recursive: true, mode: 0o700 });
				writeFileSync(join(this.#folder, MARK), `${id}\n`);
			} catch {
				// A folder we may only read. Then it is known by where it is.
			}
		for (const key of new Set([id, ...this.#keys]))
			if (!this.sql.all("SELECT 1 FROM keys WHERE key = ?", key).length)
				this.sql.run("INSERT OR IGNORE INTO keys (key, repo) VALUES (?, ?)", key, id);
	}

	/** An older Crosstie kept its log in git. What is there is taken over, also when it grew since the last time. */
	async #takeOver(git: Git) {
		const { id } = this.repo!;
		const tip = await git.info(REF);
		if (tip?.type !== "commit") return;
		if (this.sql.all("SELECT 1 FROM repos WHERE id = ? AND imported = ?", id, tip.oid).length) return;
		const lines: string[] = [];
		for (const path of (await git.run(["ls-tree", "-r", "-z", "--name-only", tip.oid])).split("\0"))
			if (FILE.test(path))
				lines.push(...((await git.read(`${tip.oid}:${path}`))?.data.toString() ?? "").split("\n"));
		this.take(lines, id);
		this.sql.run("UPDATE repos SET imported = ? WHERE id = ?", tip.oid, id);
	}

	/** Moves this repository, and what is known about it, to another project. */
	join(project: string) {
		if (!this.repo) throw new Error("There is no repository here to move.");
		const { id: repo } = this.repo;
		const name = nameOf(project);
		this.sql.transaction(() => {
			const from = this.ensure();
			this.sql.run("INSERT OR IGNORE INTO projects (name) VALUES (?)", name);
			const { id: to } = this.sql.all<{ id: number }>("SELECT id FROM projects WHERE name = ?", name)[0]!;
			if (from === to) return;
			this.sql.run("UPDATE repos SET project = ? WHERE id = ?", to, repo);
			const left = this.sql.all("SELECT 1 FROM repos WHERE project = ? LIMIT 1", from).length > 0;
			// The last one takes the project's own decisions along. Otherwise they stay where they were made.
			const which = left ? "project = ? AND repo = ?" : "project = ?";
			const values = left ? [from, repo] : [from];
			this.sql.run(`UPDATE OR IGNORE events SET project = ? WHERE ${which}`, to, ...values);
			this.sql.run(`DELETE FROM events WHERE ${which}`, ...values);
			this.sql.run("UPDATE projects SET epoch = epoch + 1 WHERE id IN (?, ?)", from, to);
			if (this.sql.all("SELECT 1 FROM shared WHERE project = ?", to).length) this.#sendAll(to);
			if (!left) {
				for (const table of ["unsent", "shared"])
					this.sql.run(`DELETE FROM ${table} WHERE project = ?`, from);
				this.sql.run("DELETE FROM projects WHERE id = ?", from);
			}
		});
		this.row();
		this.told();
	}

	/** The name this project has in the cloud, if it is shared. */
	get shared(): string | null {
		return this.#shared()?.there ?? null;
	}
	#shared(): Shared | null {
		const project = this.row();
		if (!project) return null;
		return (
			this.sql.all<Shared>(
				"SELECT project, there, epoch, seq FROM shared WHERE project = ?",
				project.id,
			)[0] ?? null
		);
	}
	/** Shares it under that name, and brings together what is here and what is there already. */
	async share(there: string): Promise<void> {
		const name = nameOf(there);
		this.sql.transaction(() => {
			const project = this.ensure();
			this.sql.run("INSERT OR REPLACE INTO shared (project, there) VALUES (?, ?)", project, name);
			this.#sendAll(project);
		});
		try {
			await this.#sync(60_000);
		} catch (error) {
			this.unshare();
			throw error;
		}
	}
	/** What is here and there stays, but from now on they go their own ways. */
	unshare() {
		const shared = this.#shared();
		if (!shared) return;
		this.sql.transaction(() => {
			for (const table of ["unsent", "shared"])
				this.sql.run(`DELETE FROM ${table} WHERE project = ?`, shared.project);
		});
		this.#away = null;
	}
	/** What a run was shown is of no use to anyone elsewhere. */
	#sendAll(project: number) {
		this.sql.run(
			"INSERT OR IGNORE INTO unsent SELECT project, seq FROM events WHERE project = ? AND t <> 'seen'",
			project,
		);
	}
	protected override insert(project: number, event: Event, json: string): boolean {
		const added = super.insert(project, event, json);
		if (added && !this.#coming && event.t !== "seen")
			this.sql.run(
				"INSERT OR IGNORE INTO unsent SELECT e.project, e.seq FROM events e JOIN shared s ON s.project = e.project WHERE e.project = ? AND e.id = ?",
				project,
				event.id,
			);
		return added;
	}

	override get notice() {
		return this.#away && `The shared memory can't be reached, so this may be out of date. ${this.#away}`;
	}
	override async events(): Promise<readonly Event[]> {
		await this.#meet(NEW);
		this.#there = this.#shared()?.seq ?? 0;
		return this.read();
	}
	override get seen(): Read {
		return { ...super.seen, there: this.#there };
	}
	/** Hears what is new in the cloud, if the last time is longer ago. Without it, we go by what we have. */
	async #meet(age: number, wait = 5000) {
		const now = Date.now();
		if (now - this.#heard < age || now < this.#rest || !this.#shared()) return;
		await this.#sync(wait).catch((error: Error) => {
			if (!(error instanceof Away)) throw error;
		});
	}

	override async append(events: NewEvent[], unless?: Settles): Promise<Event[] | null> {
		const ready = events.map(checked);
		if (!this.#shared()) {
			if (!this.write(ready, unless)) return null;
		} else if (unless) {
			const { slot, since } = unless;
			try {
				if (!(await this.#sync(15_000, { ready, settles: { slot, since: since.there ?? 0 } }))) return null;
			} catch (error) {
				if (!(error instanceof Away)) throw error;
				if (error.maybe)
					throw new Error(
						`It isn't known whether this was written. ${error.message} Ask again before you repeat it.`,
					);
				throw new Error(
					`Nothing was written. This project is shared, and a subject can only be settled where everyone sees it. ${error.message}`,
				);
			}
		} else {
			this.write(ready);
			if (ready.some(({ event }) => event.t !== "seen")) await this.#meet(0);
		}
		return ready.map(({ event }) => event);
	}

	/** Sends what the cloud hasn't got and takes what we haven't. False when it wouldn't let us settle that. */
	#sync(wait: number, last?: Last): Promise<boolean> {
		const work = async () => {
			try {
				const kept = await this.#exchange(wait, last);
				this.#heard = Date.now();
				this.#rest = 0;
				this.#away = null;
				return kept;
			} catch (error) {
				if (error instanceof Away) {
					this.#rest = Date.now() + REST;
					this.#away = error.message;
				}
				throw error;
			}
		};
		const mine = this.#queue.then(work, work);
		this.#queue = mine.catch(() => {});
		return mine;
	}
	async #exchange(wait: number, last?: Last): Promise<boolean> {
		const kept = cloudOf(home());
		if (!kept) throw new Away("This computer isn't connected to it. Connect it: crosstie cloud ADDRESS");
		const cloud = new Cloud(kept);
		for (;;) {
			const shared = this.#shared();
			if (!shared) return true;
			const { project, there, epoch, seq } = shared;
			const unsent = this.sql.all<{ seq: number; repo: string | null; json: string }>(
				"SELECT e.seq, e.repo, e.json FROM unsent u JOIN events e ON e.seq = u.seq WHERE u.project = ? ORDER BY u.seq LIMIT ?",
				project,
				LINES,
			);
			let size = 0;
			const some = unsent.filter(({ json }, i) => {
				size += json.length;
				return i === 0 || size < BYTES;
			});
			// What it settles may rest on what we haven't sent yet, so that goes first.
			const settle = !some.length && last ? last : undefined;
			const lines = settle
				? settle.ready.map(({ event }) => JSON.stringify(event))
				: some.map(({ repo, json }) =>
						repo === null ? json : JSON.stringify({ ...JSON.parse(json), repo }),
					);
			const repos = this.repos().map(({ id, name }) => ({ id, name }));
			const news = await cloud.sync(
				{ project: there, epoch, seq, lines, repos, ...(settle && { settles: settle.settles }) },
				wait,
			);
			if (this.#closed) throw new Away("It was closed meanwhile.");
			const sent = some.map((row) => row.seq);
			this.#take(shared, news, sent);
			if (settle) {
				if (news.kept) this.#from(() => this.write(settle.ready));
				return news.kept;
			}
			const more = this.sql.all("SELECT 1 FROM unsent WHERE project = ? LIMIT 1", project).length > 0;
			if (!news.more && !more && !last) return true;
		}
	}
	#from<T>(work: () => T): T {
		this.#coming = true;
		try {
			return work();
		} finally {
			this.#coming = false;
		}
	}
	#take({ project, epoch }: Shared, news: News, sent: number[]) {
		const { events } = readLines(news.lines);
		this.#from(() =>
			this.sql.transaction(() => {
				// Unshared or moved meanwhile.
				if (!this.sql.all("SELECT 1 FROM shared WHERE project = ?", project).length) return;
				for (const { id, name } of news.repos) {
					this.sql.run(
						"INSERT OR IGNORE INTO repos (id, project, name, path) VALUES (?, ?, ?, '')",
						id,
						project,
						name,
					);
					// So it is known when it is cloned here.
					this.sql.run("INSERT OR IGNORE INTO keys (key, repo) VALUES (?, ?)", id, id);
				}
				for (const event of events) {
					const { repo: _, ...said } = event;
					this.insert(project, event, JSON.stringify(said));
				}
				for (const seq of sent)
					this.sql.run("DELETE FROM unsent WHERE project = ? AND seq = ?", project, seq);
				this.sql.run("UPDATE shared SET epoch = ?, seq = ? WHERE project = ?", news.epoch, news.seq, project);
				// It started over, so it may not have what we sent before.
				if (epoch !== -1 && epoch !== news.epoch) this.#sendAll(project);
			}),
		);
		if (events.length) this.told();
	}

	/** Tells when events were added, by this process or another. */
	override watch(listener: () => void): () => void {
		const mine = () => listener();
		this.#listeners.add(mine);
		if (!this.#timer) {
			this.#last = this.#mark();
			const look = async () => {
				try {
					await this.#meet(NEW_ENOUGH);
					if (!this.#closed) this.told();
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
		const project = this.row();
		if (!project) return "";
		const [last] = this.sql.all("SELECT max(seq) AS seq FROM events WHERE project = ?", project.id);
		return `${project.id} ${project.epoch} ${last?.seq ?? 0}`;
	}
	#stop() {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}
	protected override told() {
		if (!this.#timer) return;
		const mark = this.#mark();
		if (mark === this.#last) return;
		this.#last = mark;
		for (const listener of [...this.#listeners]) queueMicrotask(listener);
	}

	override close() {
		if (this.#closed) return;
		this.#closed = true;
		this.#stop();
		this.#listeners.clear();
		this.sql.close();
	}
}

/** Two folders called "web" are two projects, until someone joins them. */
function free(sql: Sql, wanted: string): string {
	const name =
		wanted
			.replace(/[^\p{L}\p{N} ._-]+/gu, "-")
			.replace(/^[^\p{L}\p{N}]+/u, "")
			.slice(0, 60) || "project";
	for (let i = 1; ; i++) {
		const next = i === 1 ? name : `${name}-${i}`;
		if (!sql.all("SELECT 1 FROM projects WHERE name = ?", next).length) return next;
	}
}

/** The project that a repository belongs to, if it is in one. */
export async function projectOf(git: Git): Promise<string | null> {
	const keys = await keysOf(git);
	if (!existsSync(join(home(), "crosstie.db"))) return null;
	const sql = connect();
	try {
		return find(sql, keys)?.project ?? null;
	} finally {
		sql.close();
	}
}

/** Every project there is on this machine. */
export function projects(): Project[] {
	if (!existsSync(join(home(), "crosstie.db"))) return [];
	const sql = connect();
	try {
		return sql
			.all<{ id: number; name: string; pieces: number; shared: string | null }>(
				"SELECT p.id, p.name, s.there AS shared, (SELECT count(*) FROM events WHERE project = p.id AND t = 'piece') AS pieces FROM projects p LEFT JOIN shared s ON s.project = p.id ORDER BY p.name",
			)
			.map(({ id, ...project }) => ({
				...project,
				repos: sql.all<Repo>("SELECT id, name, path FROM repos WHERE project = ? ORDER BY name, id", id),
			}));
	} finally {
		sql.close();
	}
}
