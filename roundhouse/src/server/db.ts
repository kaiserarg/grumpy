import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type Row = Record<string, SQLInputValue>;

/** SQLite with the three calls we use. Statements are cached. Values are always bound, never put into the text. */
export class Db {
	readonly raw: DatabaseSync;
	#statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
	#depth = 0;

	constructor(path: string) {
		if (path !== ":memory:") {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			// The folder may have been there before, open to everyone. SQLite's other files take after this one.
			closeSync(openSync(path, "a", 0o600));
			for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, 0o600);
		}
		this.raw = new DatabaseSync(path);
		this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
		migrate(this);
	}

	#prepare(sql: string) {
		let statement = this.#statements.get(sql);
		if (!statement) {
			statement = this.raw.prepare(sql);
			this.#statements.set(sql, statement);
		}
		return statement;
	}

	all<T = Row>(sql: string, ...values: SQLInputValue[]): T[] {
		return this.#prepare(sql).all(...values) as T[];
	}
	get<T = Row>(sql: string, ...values: SQLInputValue[]): T | undefined {
		return this.#prepare(sql).get(...values) as T | undefined;
	}
	run(sql: string, ...values: SQLInputValue[]): { changes: number; id: number } {
		const result = this.#prepare(sql).run(...values);
		return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
	}
	/** All or nothing. `work` must not await. Can be nested. */
	tx<T>(work: () => T): T {
		const name = `s${this.#depth++}`;
		this.raw.exec(`SAVEPOINT ${name}`);
		try {
			const result = work();
			this.raw.exec(`RELEASE ${name}`);
			return result;
		} catch (error) {
			this.raw.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
			throw error;
		} finally {
			this.#depth--;
		}
	}
	setting<T>(key: string, fallback: T): T {
		const row = this.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
		return row ? (JSON.parse(row.value) as T) : fallback;
	}
	set(key: string, value: unknown) {
		this.run(
			"INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
			key,
			JSON.stringify(value),
		);
	}
	close() {
		this.#statements.clear();
		this.raw.close();
	}
}

const folder = join(import.meta.dirname, "migrations");

export const migrationNames = () =>
	readdirSync(folder)
		.filter((file) => file.endsWith(".sql"))
		.sort();

/** Applies migrations/NNNN_name.sql in order, each once. Never edit one that is on main: add the next number. */
function migrate(db: Db) {
	db.raw.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL) STRICT");
	const done = new Set(db.all<{ name: string }>("SELECT name FROM migrations").map((row) => row.name));
	for (const name of migrationNames()) {
		if (done.has(name)) continue;
		db.tx(() => {
			db.raw.exec(readFileSync(join(folder, name), "utf8"));
			db.run("INSERT INTO migrations (name, at) VALUES (?, ?)", name, new Date().toISOString());
		});
	}
}
