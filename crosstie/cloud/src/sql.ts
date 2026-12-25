import type { Sql, Value } from "crosstie/sql";

/** A Durable Object's SQLite, as the memory wants it. */
export const sqlOf = (storage: DurableObjectStorage): Sql => ({
	all: <T>(query: string, ...values: Value[]) => storage.sql.exec(query, ...values).toArray() as T[],
	run(query, ...values) {
		storage.sql.exec(query, ...values);
		return Number(storage.sql.exec("SELECT changes() AS changes").one().changes);
	},
	exec: (script) => void storage.sql.exec(script),
	transaction: (work) => storage.transactionSync(work),
	close() {},
});
