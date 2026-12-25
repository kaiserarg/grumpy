// Copies of the database, going back to one, and everything as JSON.
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Backup, DataState } from "../shared/settings.ts";
import { type Db, migrationNames } from "./db.ts";
import type { Hub } from "./hub.ts";
import { hash, token } from "./secrets.ts";

export class BackupProblem extends Error {}

const folder = (home: string) => join(home, "backups");
/** Names the backup that takes the database's place at the next start. */
const waiting = (home: string) => join(home, "restore-next");
const isName = /^[a-z0-9][a-z0-9-]*\.db$/;

function freeName(home: string, start: string, now: Date) {
	const two = (n: number) => String(n).padStart(2, "0");
	const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
	const base = `${start}-${day}-${two(now.getHours())}${two(now.getMinutes())}`;
	let name = `${base}.db`;
	for (let n = 2; existsSync(join(folder(home), name)); n++) name = `${base}-${n}.db`;
	return name;
}

/** SQLite writes a whole and tidy copy, also while others write to the original. */
function copyOut(db: DatabaseSync, home: string, name: string) {
	mkdirSync(folder(home), { recursive: true, mode: 0o700 });
	const path = join(folder(home), name);
	db.prepare("VACUUM INTO ?").run(path);
	chmodSync(path, 0o600);
}

export function backups(home: string): Backup[] {
	if (!existsSync(folder(home))) return [];
	return readdirSync(folder(home))
		.filter((name) => isName.test(name))
		.map((name) => {
			const { mtime, size } = statSync(join(folder(home), name));
			return { name, at: mtime.toISOString(), bytes: size };
		})
		.sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
}

export function backUp(hub: Hub): Backup {
	const name = freeName(hub.home, "roundhouse", hub.now());
	copyOut(hub.db.raw, hub.home, name);
	return backups(hub.home).find((one) => one.name === name)!;
}

function known(home: string, name: string) {
	if (!backups(home).some((one) => one.name === name)) throw new BackupProblem("There is no such backup.");
	return join(folder(home), name);
}

export function removeBackup(home: string, name: string) {
	if (restoring(home) === name)
		throw new BackupProblem("This one is about to be restored. Cancel that first.");
	rmSync(known(home, name));
}

export function restoring(home: string): string | null {
	const file = waiting(home);
	return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}

/** Looks at the backup now, and has it take the database's place when the hub starts the next time. */
export function restoreNext(home: string, name: string) {
	let db: DatabaseSync | undefined;
	try {
		const path = known(home, name);
		db = new DatabaseSync(path, { readOnly: true });
		const check = db.prepare("PRAGMA quick_check(1)").get() as Record<string, unknown>;
		if (Object.values(check)[0] !== "ok") throw new Error("damaged");
		const ran = db.prepare("SELECT name FROM migrations").all() as { name: string }[];
		if (ran.some((row) => !migrationNames().includes(row.name)))
			throw new BackupProblem("This backup was made by a newer Roundhouse. Update first.");
	} catch (error) {
		if (error instanceof BackupProblem) throw error;
		throw new BackupProblem("This file is damaged, or isn't a Roundhouse backup.");
	} finally {
		db?.close();
	}
	writeFileSync(waiting(home), name, { mode: 0o600 });
}

export const cancelRestore = (home: string) => rmSync(waiting(home), { force: true });

/** Who may come in stays as it is now: the backup knows app keys that ended since, and browsers from back then. */
function keepOut(now: DatabaseSync, path: string) {
	const list = (db: DatabaseSync, key: string): string[] => {
		const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
		return row ? JSON.parse(String(row.value)) : [];
	};
	const back = new DatabaseSync(path);
	try {
		const set = back.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
		const ended = [...new Set([...list(now, "ended_keys"), ...list(back, "ended_keys")])];
		back.exec("BEGIN");
		set.run("sessions", JSON.stringify(list(now, "sessions")));
		set.run("sign_in", '""');
		set.run("ended_keys", JSON.stringify(ended));
		// The app stays in the list, with a key that nobody has. A person can give it a new one.
		const change = back.prepare("UPDATE apps SET key_hash = ?, key_hint = '' WHERE key_hash = ?");
		for (const one of ended) change.run(hash(token()), one);
		back.exec("COMMIT");
	} finally {
		back.close();
	}
}

/**
 * Before the database is opened. What was there becomes a backup itself, so this can be undone the same way.
 * Stopped halfway, it starts over at the next start: the marker goes last.
 */
export function applyRestore(home: string, now = new Date()): { from: string; kept: string | null } | null {
	const from = restoring(home);
	if (!from) return null;
	const source = known(home, from);
	const path = join(home, "roundhouse.db");
	let kept: string | null = null;
	if (existsSync(path)) {
		kept = freeName(home, "before-restore", now);
		const old = new DatabaseSync(path);
		try {
			copyOut(old, home, kept);
			copyFileSync(source, `${path}.new`);
			keepOut(old, `${path}.new`);
		} finally {
			old.close();
		}
	} else copyFileSync(source, `${path}.new`);
	for (const end of ["-wal", "-shm"]) rmSync(path + end, { force: true });
	renameSync(`${path}.new`, path);
	cancelRestore(home);
	return { from, kept };
}

export function dataState(hub: Hub): DataState {
	const file = join(hub.home, "roundhouse.db");
	const size = (path: string) => (existsSync(path) ? statSync(path).size : 0);
	const count = (table: "ledger" | "conversations") =>
		hub.db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;
	return {
		folder: hub.home,
		bytes: size(file) + size(`${file}-wal`),
		requests: count("ledger"),
		since: hub.db.get<{ at: string | null }>("SELECT min(at) AS at FROM ledger")!.at,
		conversations: count("conversations"),
		backups: backups(hub.home),
		restoring: restoring(hub.home),
	};
}

export const requestsBefore = (hub: Hub, at: string) =>
	hub.db.get<{ n: number }>("SELECT count(*) AS n FROM ledger WHERE at < ?", at)!.n;

/** What the router learned stays; only the rows it learned from go. */
export function forgetRequestsBefore(hub: Hub, at: string): number {
	return hub.db.tx(() => {
		hub.db.run("DELETE FROM route_feedback WHERE ledger IN (SELECT id FROM ledger WHERE at < ?)", at);
		const { changes } = hub.db.run("DELETE FROM ledger WHERE at < ?", at);
		hub.db.run("DELETE FROM usage_hours WHERE requests <= 0 AND failed <= 0");
		return changes;
	});
}

/** Settings that only mean something to this hub, or let someone in. */
const ownSettings = new Set(["sign_in", "sessions", "ended_keys", "secrets_salt", "catalog", "notices_push"]);
const skipped = /^(migrations|usage_hours|quota_holds|sqlite_.*)$/;
const secretColumn = /(^|_)(sealed|hash|secret)$/;

/** Every table as JSON, without keys, a piece at a time so that a long history doesn't fill the memory. */
export function* exported(db: Db, now: Date): Generator<string> {
	yield `{"format":"roundhouse-export-1","at":${JSON.stringify(now.toISOString())},"tables":{`;
	const tables = db.raw
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
		.all() as { name: string }[];
	let first = true;
	for (const { name } of tables) {
		if (skipped.test(name)) continue;
		yield `${first ? "" : ","}\n${JSON.stringify(name)}:[`;
		first = false;
		let piece = "";
		let before = "";
		for (const row of db.raw.prepare(`SELECT * FROM "${name}"`).iterate() as Iterable<
			Record<string, unknown>
		>) {
			if (name === "settings" && ownSettings.has(String(row.key))) continue;
			const shown = Object.fromEntries(Object.entries(row).filter(([column]) => !secretColumn.test(column)));
			piece += `${before}\n${JSON.stringify(shown)}`;
			before = ",";
			if (piece.length > 64_000) {
				yield piece;
				piece = "";
			}
		}
		yield `${piece}]`;
	}
	yield "}}\n";
}
