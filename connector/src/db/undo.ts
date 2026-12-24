import { z } from "zod";
import type { Plan } from "../../../src/gate/messages.ts";
import { type Context, type Draft, Refusal } from "../executor.ts";
import {
	type Database,
	type Row,
	type Table,
	count,
	hashRows,
	keyColumns,
	keyOf,
	names,
	open,
	parameters,
	previewOf,
	quote,
	transaction,
} from "./safety.ts";

const rows = z.array(z.array(z.string().nullable())).min(1);
const savedSchema = z.object({
	v: z.literal(1),
	database: z.string(),
	table: z.object({ schema: z.string(), name: z.string() }),
	columns: z.array(z.object({ name: z.string(), type: z.string() })),
	/** Every value of every row, before and after our change. Null when there were no such rows. */
	before: rows.nullable(),
	after: rows.nullable(),
});
export type Saved = z.output<typeof savedSchema>;

/** Postgres takes 65,535 values in one statement. */
const MAX_VALUES = 30_000;

/** `rows` in pieces small enough for one statement, each as a list of values with their types. */
function* pieces(table: Table, rows: Row[], indexes: number[]) {
	const size = Math.max(1, Math.floor(MAX_VALUES / indexes.length));
	for (let start = 0; start < rows.length; start += size) {
		const { values, add } = parameters();
		const lines = rows
			.slice(start, start + size)
			.map((row) => `(${indexes.map((i) => add(row[i]!, table.columns[i]!)).join(", ")})`);
		yield { sql: lines.join(", "), values };
	}
}

/** The rows that now have the same keys as `rows`, locked. */
async function current(database: Database, table: Table, rows: Row[]) {
	const found: Row[] = [];
	const key = names(keyColumns(table));
	for (const { sql, values } of pieces(table, rows, table.key)) {
		found.push(
			...(await database.query(
				`SELECT ${names(table.columns)} FROM ONLY ${table.sql} WHERE (${key}) IN (${sql}) FOR UPDATE`,
				values,
			)),
		);
	}
	return new Map(found.map((row) => [keyOf(table, row), row]));
}

const same = (a: Row | undefined, b: Row) => !!a && a.every((value, index) => value === b[index]);

/** Which rows are not as we left them. */
async function conflicts(database: Database, table: Table, { before, after }: Saved) {
	const now = await current(database, table, (after ?? before)!);
	// After a delete, the rows should still be gone.
	return after ? after.filter((row) => !same(now.get(keyOf(table, row)), row)) : [...now.values()];
}

function refuseConflicts(table: Table, changed: Row[], total: number) {
	const key = keyColumns(table);
	const list = changed
		.slice(0, 20)
		.map((row) => table.key.map((i, at) => `${key[at]!.name} ${row[i]}`.slice(0, 80)).join(", "))
		.join("; ");
	const more = changed.length > 20 ? `; and ${changed.length - 20} more` : "";
	return new Refusal(
		`${changed.length} of ${count(total)} changed since: ${list}${more}. Nothing was put back.`,
	);
}

/** Puts back what was there, in the open transaction, and makes sure it is exactly that. */
async function restore(database: Database, saved: Saved) {
	const table = await open(database, saved.database, saved.table);
	const columns = table.columns.map(({ name, type }) => ({ name, type }));
	if (JSON.stringify(columns) !== JSON.stringify(saved.columns)) {
		throw new Refusal(`The columns of ${table.label} changed since, so nothing was put back.`);
	}
	const { before, after } = saved;
	const total = (after ?? before)!.length;
	const changed = await conflicts(database, table, saved);
	if (changed.length > 0) throw refuseConflicts(table, changed, total);

	const all = table.columns.map((_, index) => index);
	const key = keyColumns(table);
	const done: Row[] = [];
	if (!before) {
		for (const { sql, values } of pieces(table, after!, table.key)) {
			done.push(
				...(await database.query(
					`DELETE FROM ONLY ${table.sql} WHERE (${names(key)}) IN (${sql}) RETURNING ${names(table.columns)}`,
					values,
				)),
			);
		}
	} else if (!after) {
		for (const { sql, values } of pieces(table, before, all)) {
			done.push(
				...(await database.query(
					`INSERT INTO ${table.sql} (${names(table.columns)}) VALUES ${sql} RETURNING ${names(table.columns)}`,
					values,
				)),
			);
		}
	} else {
		// Only the columns that we changed, and the key to find the row by.
		const set = all.filter((i) => before.some((row, at) => row[i] !== after[at]![i]));
		if (set.length === 0) return { table, total };
		const used = [...table.key, ...set];
		const target = (i: number) => quote(table.columns[i]!.name);
		for (const { sql, values } of pieces(table, before, used)) {
			done.push(
				...(await database.query(
					`UPDATE ONLY ${table.sql} t SET ${set.map((i) => `${target(i)} = v.c${i}`).join(", ")}
					FROM (VALUES ${sql}) v (${used.map((i) => `c${i}`).join(", ")})
					WHERE ${table.key.map((i) => `t.${target(i)} = v.c${i}`).join(" AND ")}
					RETURNING ${all.map((i) => `t.${target(i)}`).join(", ")}`,
					values,
				)),
			);
		}
	}
	const byKey = new Map(done.map((row) => [keyOf(table, row), row]));
	const expected = (before ?? after)!;
	if (done.length !== total || !expected.every((row) => same(byKey.get(keyOf(table, row)), row))) {
		throw new Refusal("The rows would not be exactly what they were, so nothing was put back.");
	}
	return { table, total };
}

export const planUndo = (data: unknown, context: Context): Promise<Draft> => {
	const saved = savedSchema.parse(data);
	return transaction(saved.database, context, false, async (database) => {
		const { table, total } = await restore(database, saved);
		const { before, after } = saved;
		return {
			summary: before
				? `Put back ${count(total)} in ${table.label}`
				: `Take ${count(total)} out of ${table.label} again`,
			// The other way around: what we wrote is there now.
			preview: previewOf(table, after, before),
			before: after && (await hashRows(table, after)),
			after: before && (await hashRows(table, before)),
			rows: total,
			undoable: false,
		};
	});
};

export const runUndo = (data: unknown, plan: Plan, context: Context): Promise<void> => {
	const saved = savedSchema.parse(data);
	return transaction(saved.database, context, true, async (database) => {
		const { table, total } = await restore(database, saved);
		const before = saved.after && (await hashRows(table, saved.after));
		const after = saved.before && (await hashRows(table, saved.before));
		if (plan.rows !== total || plan.before !== before || plan.after !== after) {
			throw new Refusal("This is not what the preview showed. Nothing was put back.");
		}
	});
};
