import type { OperationOf } from "../../../src/gate/operations.ts";
import { type Change, Refusal } from "../executor.ts";
import {
	AUTOMATIC,
	columnOf,
	count,
	type Database,
	hashRows,
	names,
	open,
	parameters,
	previewOf,
	quote,
	type Row,
	type Shown,
	type Table,
	toWrite,
	transaction,
} from "./safety.ts";
import { planUndo, runUndo, type Saved } from "./undo.ts";

type Insert = OperationOf<"database.insert">;

/** `rows` are as they are in the table. `shown` marks what will differ every time, such as a new number. */
async function add(database: Database, table: Table, operation: Insert) {
	const rows: Row[] = [];
	const shown: Shown[] = [];
	for (const given of operation.rows) {
		const { values, add } = parameters();
		const columns = Object.keys(given).map((name) => columnOf(table, name));
		if (columns.length === 0) throw new Refusal("Set at least one column.");
		const missing = table.columns.filter((column) => !columns.includes(column));
		const unknown = missing.find((column) => column.fill === "unknown");
		if (unknown) {
			throw new Refusal(
				`${unknown.name} is filled in by a function that could change something else. Give it a value.`,
			);
		}
		const places = columns.map((column) => add(toWrite(given[column.name]!, column), column));
		const added = await database.query(
			`INSERT INTO ${table.sql} (${columns.map((column) => quote(column.name)).join(", ")})
			VALUES (${places.join(", ")}) RETURNING ${names(table.columns)}`,
			values,
		);
		if (added.length !== 1) throw new Refusal("The database did not add the row as asked.");
		rows.push(added[0]!);
		shown.push(
			table.columns.map((column, index) =>
				column.fill === "automatic" && missing.includes(column) ? AUTOMATIC : added[0]![index]!,
			),
		);
	}
	return { rows, shown };
}

export const databaseInsert: Change<"database.insert"> = {
	// Adds the rows and takes them back. A sequence may skip a few numbers, as after any failed insert.
	plan: (operation, context) =>
		transaction(operation.database, context, false, async (database) => {
			const table = await open(database, operation.database, operation.table);
			const { rows, shown } = await add(database, table, operation);
			return {
				summary: `Add ${count(rows.length)} to ${table.label}`,
				preview: previewOf(table, null, shown, new Set(operation.rows.flatMap(Object.keys))),
				before: null,
				after: await hashRows(table, shown),
				rows: rows.length,
				undoable: true,
			};
		}),
	run: (operation, planned, context) =>
		transaction(operation.database, context, true, async (database) => {
			const table = await open(database, operation.database, operation.table);
			const { rows, shown } = await add(database, table, operation);
			if (rows.length !== planned.rows || (await hashRows(table, shown)) !== planned.after) {
				throw new Refusal(
					"The result would differ from the preview. Nothing was added. Ask again for a new preview.",
				);
			}
			await context.restorePoints.save(context.operationId, operation.kind, {
				v: 1,
				database: operation.database,
				table: operation.table,
				columns: table.columns.map(({ name, type }) => ({ name, type })),
				before: null,
				after: rows,
			} satisfies Saved);
		}),
	planUndo,
	runUndo,
};
