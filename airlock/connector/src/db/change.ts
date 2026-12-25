import type { Condition, OperationOf } from "../../../src/gate/operations.ts";
import { type Change, type Context, type Draft, Refusal } from "../executor.ts";
import {
	checkSize,
	columnOf,
	count,
	type Database,
	hashRows,
	keyColumns,
	keyOf,
	MAX_ROWS,
	names,
	open,
	parameters,
	previewOf,
	quote,
	type Row,
	type Table,
	toText,
	toWrite,
	transaction,
} from "./safety.ts";
import { planUndo, runUndo, type Saved } from "./undo.ts";

type Changing = OperationOf<"database.update"> | OperationOf<"database.delete">;

/** All conditions, with every value as a parameter. */
function conditionsOf(
	table: Table,
	conditions: Condition[],
	add: ReturnType<typeof parameters>["add"],
) {
	if (conditions.length === 0) throw new Refusal("Say which rows, with at least one condition.");
	return conditions
		.map(({ column: name, is, value }) => {
			const column = columnOf(table, name);
			// How many rows match would tell the agent what it isn't allowed to read.
			if (!column.readable) {
				throw new Refusal(`Agents may not read ${name}, so it can't be used to choose rows.`);
			}
			const field = quote(column.name);
			if (is === "null" || is === "not null") {
				if (value !== undefined) throw new Refusal(`"${is}" takes no value.`);
				return `${field} IS ${is === "null" ? "NULL" : "NOT NULL"}`;
			}
			const list = Array.isArray(value) ? value : [value];
			if (Array.isArray(value) !== (is === "in")) {
				throw new Refusal(is === "in" ? '"in" needs a list.' : `"${is}" needs a single value.`);
			}
			const places = list.map((item) => {
				if (item === undefined) throw new Refusal(`"${is}" needs a value.`);
				if (item === null) {
					throw new Refusal(`Nothing is ever "${is}" null. Use "null" or "not null" instead.`);
				}
				return add(toText(item), column);
			});
			return is === "in"
				? `${field} IN (${places.join(", ")})`
				: `${field} ${is === "!=" ? "<>" : is} ${places[0]}`;
		})
		.join(" AND ");
}

/** The rows that match, locked, in key order. They stay as they are until the transaction ends. */
async function matching(
	database: Database,
	table: Table,
	operation: Changing,
	planned: number | null,
) {
	const { values, add } = parameters();
	const where = conditionsOf(table, operation.where, add);
	const [found] = (
		await database.query(`SELECT count(*) FROM ONLY ${table.sql} WHERE ${where}`, values)
	)[0]!;
	const total = Number(found);
	if (total > MAX_ROWS) {
		throw new Refusal(
			`${count(total)} match. One change may touch at most ${count(MAX_ROWS)}. Narrow it down.`,
		);
	}
	if (planned !== null && total !== planned) {
		throw new Refusal(
			`${count(total)} match now, but the preview showed ${planned.toLocaleString("en-US")}. Nothing was changed. Ask again for a new preview.`,
		);
	}
	if (total === 0) throw new Refusal(`No rows in ${table.label} match.`);
	await checkSize(database, table, where, values);
	return database.query(
		`SELECT ${names(table.columns)} FROM ONLY ${table.sql} WHERE ${where}
		ORDER BY ${names(keyColumns(table))} FOR UPDATE`,
		values,
	);
}

/** Makes the change to exactly the rows in `before`, and returns what they are now, in the same order. */
async function apply(database: Database, table: Table, operation: Changing, before: Row[]) {
	const { values, add } = parameters();
	let sql: string;
	if (operation.kind === "database.update") {
		const set = Object.entries(operation.set).map(([name, value]) => {
			const column = columnOf(table, name);
			if (keyColumns(table).includes(column)) {
				throw new Refusal(`${name} is part of the primary key, which can't be changed.`);
			}
			return `${quote(name)} = ${add(toWrite(value, column), column)}`;
		});
		if (set.length === 0) throw new Refusal("Set at least one column.");
		sql = `UPDATE ONLY ${table.sql} SET ${set.join(", ")}`;
	} else {
		sql = `DELETE FROM ONLY ${table.sql}`;
	}
	const changed = await database.query(
		`${sql} WHERE ${conditionsOf(table, operation.where, add)} RETURNING ${names(table.columns)}`,
		values,
	);
	const byKey = new Map(changed.map((row) => [keyOf(table, row), row]));
	const after = before.map((row) => byKey.get(keyOf(table, row)));
	if (changed.length !== before.length || after.some((row) => !row)) {
		throw new Refusal(
			"The database changed other rows than the ones it showed. Nothing was saved.",
		);
	}
	return operation.kind === "database.update" ? (after as Row[]) : null;
}

/**
 * Makes the change for real and takes it back, so the preview holds what the database itself makes of the
 * values, and a broken constraint shows before anyone is asked.
 */
const plan = (operation: Changing, context: Context) =>
	transaction(operation.database, context, false, async (database): Promise<Draft> => {
		const table = await open(database, operation.database, operation.table);
		const before = await matching(database, table, operation, null);
		const after = await apply(database, table, operation, before);
		const verb = operation.kind === "database.update" ? "Change" : "Delete";
		return {
			summary: `${verb} ${count(before.length)} in ${table.label}`,
			preview: previewOf(
				table,
				before,
				after,
				new Set(operation.kind === "database.update" ? Object.keys(operation.set) : []),
			),
			before: await hashRows(table, before),
			after: after && (await hashRows(table, after)),
			rows: before.length,
			undoable: true,
		};
	});

const run: Change<Changing["kind"]>["run"] = (operation, planned, context) =>
	transaction(operation.database, context, true, async (database) => {
		if (planned.rows === null || planned.before === null)
			throw new Refusal("The plan is incomplete.");
		const table = await open(database, operation.database, operation.table);
		const before = await matching(database, table, operation, planned.rows);
		if ((await hashRows(table, before)) !== planned.before) {
			throw new Refusal(
				"The rows are no longer what the preview showed. Nothing was changed. Ask again for a new preview.",
			);
		}
		const after = await apply(database, table, operation, before);
		if ((after && (await hashRows(table, after))) !== planned.after) {
			throw new Refusal(
				"The result would differ from the preview. Nothing was changed. Ask again for a new preview.",
			);
		}
		// Nobody else sees the change yet. If this fails, it never happened.
		await context.restorePoints.save(context.operationId, operation.kind, {
			v: 1,
			database: operation.database,
			table: operation.table,
			columns: table.columns.map(({ name, type }) => ({ name, type })),
			before,
			after,
		} satisfies Saved);
	});

export const databaseUpdate: Change<"database.update"> = { plan, run, planUndo, runUndo };
export const databaseDelete: Change<"database.delete"> = { plan, run, planUndo, runUndo };
