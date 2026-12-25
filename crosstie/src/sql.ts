// The little of SQLite that is needed, so the same memory runs on this machine and in the cloud, which brings its own.

import { DatabaseSync, type StatementSync } from "node:sqlite";

export type Value = string | number | null;
export interface Sql {
	all<T = Record<string, Value>>(query: string, ...values: Value[]): T[];
	/** Gives how many rows it changed. */
	run(query: string, ...values: Value[]): number;
	/** Several statements, without values. */
	exec(script: string): void;
	transaction<T>(work: () => T): T;
	close(): void;
}

/** SQLite as Node has it. */
export function sqlite(path: string): Sql {
	const db = new DatabaseSync(path);
	const ready = new Map<string, StatementSync>();
	const prepare = (query: string) => {
		let statement = ready.get(query);
		if (!statement) {
			statement = db.prepare(query);
			ready.set(query, statement);
		}
		return statement;
	};
	return {
		all: <T>(query: string, ...values: Value[]) => prepare(query).all(...values) as T[],
		run: (query, ...values) => Number(prepare(query).run(...values).changes),
		exec: (script) => db.exec(script),
		transaction(work) {
			db.exec("BEGIN IMMEDIATE");
			try {
				const result = work();
				db.exec("COMMIT");
				return result;
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		close: () => db.close(),
	};
}
