import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/** Raise it when the scanner reads something differently: what was worked out before is then forgotten. */
const VERSION = 1;
const MOST = 500_000;

/**
 * Remembers between runs what was read from blobs, so that a command that has just started doesn't have to take
 * the whole repository apart again. Only a help: when it can't be opened or written, everything still works.
 */
export class Shelf {
	#db: DatabaseSync | null = null;
	#get: StatementSync | null = null;
	#fresh = new Map<string, string>();

	constructor(common: string) {
		try {
			const folder = join(common, "crosstie");
			mkdirSync(folder, { recursive: true, mode: 0o700 });
			const db = new DatabaseSync(join(folder, "ties.db"));
			this.#db = db;
			db.exec("PRAGMA busy_timeout = 200; PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;");
			if (db.prepare("PRAGMA user_version").get()?.user_version !== VERSION)
				db.exec(`DROP TABLE IF EXISTS answers; PRAGMA user_version = ${VERSION}`);
			db.exec("CREATE TABLE IF NOT EXISTS answers (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
			this.#get = db.prepare("SELECT value FROM answers WHERE key = ?");
		} catch {
			this.close();
		}
	}

	get<T>(key: string): T | undefined {
		try {
			const value = this.#fresh.get(key) ?? (this.#get?.get(key)?.value as string | undefined);
			return value === undefined ? undefined : (JSON.parse(value) as T);
		} catch {
			return undefined;
		}
	}
	set(key: string, value: unknown) {
		if (this.#db) this.#fresh.set(key, JSON.stringify(value));
		if (this.#fresh.size >= 5000) this.flush();
	}
	flush() {
		const db = this.#db;
		if (!db || !this.#fresh.size) return;
		const fresh = [...this.#fresh];
		this.#fresh.clear();
		try {
			db.exec("BEGIN IMMEDIATE");
			const put = db.prepare("INSERT OR IGNORE INTO answers VALUES (?, ?)");
			for (const [key, value] of fresh) put.run(key, value);
			if (Number(db.prepare("SELECT count(*) AS n FROM answers").get()?.n) > MOST)
				db.exec("DELETE FROM answers");
			db.exec("COMMIT");
		} catch {
			// Another process is writing, or the disk is full. We work it out again next time.
			if (db.isTransaction) db.exec("ROLLBACK");
		}
	}
	close() {
		this.flush();
		try {
			this.#db?.close();
		} catch {}
		this.#db = null;
		this.#get = null;
	}
}
