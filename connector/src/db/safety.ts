import { createHash } from "node:crypto";
import { Socket } from "node:net";
import pg from "pg";
import type { Preview } from "../../../src/gate/messages.ts";
import type { Cell } from "../../../src/gate/operations.ts";
import { hashOf } from "../../../src/gate/sign.ts";
import { type Context, Refusal } from "../executor.ts";
import { hasMarker, hideInPart } from "../secrets.ts";

export const MAX_ROWS = 1000;
/** Rows are held in memory and written to the restore point, so there is a limit to their size too. */
const MAX_BYTES = 20 * 1024 * 1024;
const PREVIEW_ROWS = 50;
const COMMIT_WAIT = 15_000;

/** The database never said whether the change was saved. It must not be tried again. */
export class OutcomeUnknown extends Error {}

/** Values are always the database's own text for them, so none is bent by becoming a JavaScript value. */
export type Value = string | null;
export type Row = Value[];
export type TableName = { schema: string; name: string };
export type Column = {
	name: string;
	/** Fit for a cast, without a length: casting to varchar(3) would cut text off without a word. */
	type: string;
	/** Where the value comes from when none is given. `fixed` is always the same or nothing. */
	fill: "fixed" | "automatic" | "unknown";
	/** Whether the reading role may see it. If not, nothing may depend on what is in it. */
	readable: boolean;
};
export type Table = {
	/** For people: shop/public.orders. */
	label: string;
	/** For SQL, quoted. */
	sql: string;
	columns: Column[];
	/** Positions in `columns` of the primary key. */
	key: number[];
};

const plain = { getTypeParser: () => (value: string) => value } as unknown as pg.CustomTypesConfig;

export type Database = {
	/** The user that agents read with. It may see less than the one that makes changes. */
	reader: string;
	query: (sql: string, values?: Value[]) => Promise<Row[]>;
};

export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const names = (columns: Column[]) => columns.map((column) => quote(column.name)).join(", ");
export const keyColumns = (table: Table) => table.key.map((index) => table.columns[index]!);
export const count = (rows: number) =>
	`${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"}`;
export const toText = (value: Cell): Value => (value === null ? null : String(value));

/** A value to write. One of our own markers in it means the agent copied a secret it was not shown. */
export function toWrite(value: Cell, column: Column): Value {
	const text = toText(value);
	if (text !== null && hasMarker(text)) {
		throw new Refusal(
			`The value for ${column.name} holds a hidden secret's stand-in, which would replace the real one.`,
		);
	}
	return text;
}

/** Collects values for a statement, and returns the place each one gets. */
export function parameters() {
	const values: Value[] = [];
	return {
		values,
		add: (value: Value, column: Column) => `$${values.push(value)}::${column.type}`,
	};
}

/**
 * Runs `work` in one transaction, and commits only when `commit` is set. Until then every way out,
 * including a lost connection, leaves the database as it was.
 */
export async function transaction<T>(
	database: string,
	context: Context,
	commit: boolean,
	work: (database: Database) => Promise<T>,
): Promise<T> {
	if (!Object.hasOwn(context.settings.databases, database)) {
		throw new Refusal(`This server has no database called ${database}.`);
	}
	context.signal.throwIfAborted();
	// Our own socket, because the driver has no way to drop a connection that is busy.
	const socket = new Socket();
	const client = new pg.Client({
		connectionString: context.settings.databases[database]!.writeUrl,
		connectionTimeoutMillis: 10_000,
		stream: () => socket,
	});
	// A lost connection also fails the query that was waiting. Without this it would end the process.
	client.on("error", () => {});
	const drop = () => socket.destroy();
	context.signal.addEventListener("abort", drop, { once: true });
	try {
		await client.connect();
		// None of these takes the transaction's snapshot. That must wait until the table is locked.
		await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ;
			SET LOCAL search_path = pg_catalog, pg_temp;
			SET LOCAL standard_conforming_strings = on;
			SET LOCAL client_encoding = 'UTF8';
			SET LOCAL TimeZone = 'UTC';
			SET LOCAL DateStyle = 'ISO, YMD';
			SET LOCAL IntervalStyle = 'postgres';
			SET LOCAL extra_float_digits = 1;
			SET LOCAL bytea_output = 'hex';
			SET LOCAL lc_monetary = 'C';
			SET LOCAL xmloption = 'content';
			SET LOCAL row_security = off;
			SET LOCAL lock_timeout = '5s';
			SET LOCAL statement_timeout = '10s';
			SET LOCAL idle_in_transaction_session_timeout = '30s';
			SET CONSTRAINTS ALL IMMEDIATE`);
		const { readUrl } = context.settings.databases[database]!;
		const result = await work({
			reader: new pg.Client({ connectionString: readUrl }).user ?? "",
			query: async (text, values) => {
				const answer = await client.query<Row>({ text, values, rowMode: "array", types: plain });
				return answer.rows;
			},
		});
		context.signal.throwIfAborted();
		if (!commit) await client.query("ROLLBACK");
		else {
			// From here on, giving up would only mean not knowing.
			context.signal.removeEventListener("abort", drop);
			await save(client);
		}
		return result;
	} catch (error) {
		throw explain(error, context.signal.aborted);
	} finally {
		context.signal.removeEventListener("abort", drop);
		socket.destroy();
	}
}

async function save(client: pg.Client) {
	let timer: NodeJS.Timeout | undefined;
	let command: string;
	try {
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("No answer")), COMMIT_WAIT);
		});
		command = (await Promise.race([client.query("COMMIT"), late])).command;
	} catch (error) {
		// A broken constraint or a clash with someone else is a clear no. Anything else could be either.
		if (error instanceof pg.DatabaseError && /^(23|40001|40002|40P01)/.test(error.code ?? ""))
			throw error;
		throw new OutcomeUnknown(
			"The database did not confirm the change, so it may or may not have happened. It was not tried again. Look at the rows before asking for anything else.",
		);
	} finally {
		clearTimeout(timer);
	}
	if (command !== "COMMIT") throw new Error("The database did not save the change.");
}

/** Says what went wrong, without addresses or the values of rows. */
function explain(error: unknown, aborted: boolean): unknown {
	if (error instanceof Refusal || error instanceof OutcomeUnknown) return error;
	if (aborted) return new Error("The time for this was up. Nothing was changed.");
	if (!(error instanceof pg.DatabaseError)) {
		const code = (error as { code?: unknown } | null)?.code;
		const lost =
			(error instanceof Error && /^(Connection terminated|timeout expired)/.test(error.message)) ||
			(typeof code === "string" && /^(ECONN|EPIPE|ENOTFOUND|EAI_|ETIMEDOUT|EHOST|ENET)/.test(code));
		return lost ? new Error("The database can't be reached. Nothing was changed.") : error;
	}
	const code = error.code ?? "";
	if (code.startsWith("28") || code === "3D000") {
		return new Error(
			"The database did not accept the connection. Check its address in the settings.",
		);
	}
	if (code === "40001" || code === "40P01") {
		return new Refusal(
			"Someone else changed these rows at the same moment. Nothing was changed. Ask again.",
		);
	}
	if (code === "55P03") {
		return new Refusal("Someone else is holding these rows. Nothing was changed. Try again later.");
	}
	if (code === "57014")
		return new Refusal("This took too long, so it was stopped. Nothing was changed.");
	if (code === "42P01" || code === "3F000") return new Refusal("There is no such table.");
	if (code === "42501") {
		return new Refusal(`The database doesn't allow this for Airlock's user: ${error.message}.`);
	}
	// 22: a value that doesn't fit. 23: a constraint. 42: such as comparing what can't be compared.
	if (/^(22|23|42)/.test(code)) return new Refusal(`The database refused: ${error.message}.`);
	return new Error(`The database stopped this: ${error.message}. Nothing was changed.`);
}

/**
 * Locks the table against changes to its structure, then reads that structure, and refuses every table
 * where a change could do more than what a preview shows, or couldn't be taken back exactly.
 */
export async function open(database: Database, where: string, table: TableName): Promise<Table> {
	const label = `${where}/${table.schema}.${table.name}`;
	// Postgres would cut a longer name off, and then it might be the name of another table.
	if ([table.schema, table.name].some((name) => Buffer.byteLength(name) > 63)) {
		throw new Refusal("There is no such table.");
	}
	if (/^pg_|^information_schema$/.test(table.schema)) {
		throw new Refusal("The database's own tables can't be changed.");
	}
	const sql = `${quote(table.schema)}.${quote(table.name)}`;
	await database.query(`LOCK TABLE ONLY ${sql} IN ROW EXCLUSIVE MODE`);

	const [version, encoding] = (
		await database.query(
			"SELECT current_setting('server_version_num'), current_setting('server_encoding')",
		)
	)[0]!;
	if (Number(version) < 120_000) throw new Refusal("Changes need Postgres 12 or newer.");
	if (encoding === "SQL_ASCII") {
		throw new Refusal(
			"This database doesn't say how its text is encoded, so it can't be restored exactly.",
		);
	}

	const found = await database.query(
		`SELECT c.oid, c.relkind,
			c.relispartition OR c.relkind = 'p',
			EXISTS (SELECT FROM pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid),
			EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal),
			EXISTS (SELECT FROM pg_rewrite r WHERE r.ev_class = c.oid),
			c.relrowsecurity OR c.relforcerowsecurity,
			(SELECT string_agg(DISTINCT f.conrelid::regclass::text, ', ') FROM pg_constraint f
				WHERE f.confrelid = c.oid AND f.contype = 'f'
				AND (f.confdeltype IN ('c', 'n', 'd') OR f.confupdtype IN ('c', 'n', 'd'))),
			EXISTS (SELECT FROM pg_constraint k
				JOIN pg_depend d ON d.classid = 'pg_constraint'::regclass AND d.objid = k.oid
				JOIN pg_proc p ON d.refclassid = 'pg_proc'::regclass AND p.oid = d.refobjid
				WHERE k.conrelid = c.oid AND k.contype = 'c' AND p.provolatile = 'v')
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1::text AND c.relname = $2::text`,
		[table.schema, table.name],
	);
	if (!found[0]) throw new Refusal("There is no such table.");
	const [oid, kind, partitioned, inherits, triggers, rules, security, cascades, checks] = found[0];
	const refuse = (reason: string) => new Refusal(`${label} can't be changed here: ${reason}.`);
	if (partitioned === "t") throw refuse("it is partitioned");
	if (kind === "v" || kind === "m") throw refuse("it is a view");
	if (kind !== "r") throw refuse("it is not an ordinary table");
	if (inherits === "t") throw refuse("it inherits from another table, or another inherits from it");
	if (triggers === "t") throw refuse("it has a trigger, which could change something else");
	if (rules === "t") throw refuse("it has a rule, which could change something else");
	if (security === "t") throw refuse("it has row security, which can hide rows from the preview");
	if (cascades) {
		throw refuse(`changing it can change or delete rows in ${cascades}, through a foreign key`);
	}
	if (checks === "t")
		throw refuse("one of its checks calls a function that could change something");

	const attributes = await database.query(
		`SELECT a.attname, format_type(a.atttypid, -1), a.attidentity, a.attgenerated <> '',
			CASE WHEN t.typtype = 'd' AND t.typdefault IS NOT NULL AND d.adbin IS NULL THEN 'domain()'
				ELSE pg_get_expr(d.adbin, d.adrelid) END,
			(SELECT array_position(k.conkey, a.attnum) FROM pg_constraint k
				WHERE k.conrelid = a.attrelid AND k.contype = 'p'),
			EXISTS (SELECT FROM pg_roles r JOIN pg_class c ON c.oid = a.attrelid
				WHERE r.rolname = $2::text AND has_schema_privilege(r.oid, c.relnamespace, 'USAGE')
				AND has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT'))
		FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
		LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attnum`,
		[oid!, database.reader],
	);
	const key: [place: number, index: number][] = [];
	const columns = attributes.map(
		([name, type, identity, generated, expression, place, readable], index) => {
			if (generated === "t") throw refuse(`the database works out ${name} by itself`);
			if (identity === "a") throw refuse(`the database always numbers ${name} by itself`);
			if (place) key.push([Number(place), index]);
			const fill = identity === "d" ? "automatic" : fillOf(expression ?? null);
			return { name: name!, type: type!, fill, readable: readable === "t" } satisfies Column;
		},
	);
	if (key.length === 0) throw refuse("it has no primary key, so its rows can't be told apart");
	key.sort(([a], [b]) => a - b);
	return { label, sql, columns, key: key.map(([, index]) => index) };
}

/** Functions that fill a column in without touching anything else. Those from elsewhere show their schema. */
const HARMLESS =
	/^(nextval|now|timezone|clock_timestamp|statement_timestamp|transaction_timestamp|gen_random_uuid|uuidv4|uuidv7|CURRENT_TIMESTAMP|CURRENT_TIME|LOCALTIMESTAMP|LOCALTIME)$/;
/** Words after which a bracket isn't a call: types with a length. */
const LENGTHS = /^(numeric|varying|character|bpchar|bit|zone|time|timestamp|interval)$/;

function fillOf(expression: string | null): Column["fill"] {
	if (expression === null) return "fixed";
	const code = expression.replace(/E?'(?:[^'\\]|''|\\.)*'/g, "''");
	const calls = [
		...code.matchAll(/((?:[\w$]+|"(?:[^"]|"")*")(?:\.(?:[\w$]+|"(?:[^"]|"")*"))*)\s*\(/g),
	]
		.map((match) => match[1]!)
		.filter((name) => !LENGTHS.test(name));
	if (calls.some((name) => !HARMLESS.test(name))) return "unknown";
	const moving = /\b(CURRENT_\w+|LOCALTIME\w*|SESSION_USER|USER)\b/.test(code);
	return calls.length > 0 || moving ? "automatic" : "fixed";
}

export function columnOf(table: Table, name: string) {
	const column = table.columns.find((column) => column.name === name);
	if (!column) throw new Refusal(`${table.label} has no column called ${name}.`);
	return column;
}

export async function checkSize(database: Database, table: Table, where: string, values: Value[]) {
	const [bytes] = (
		await database.query(
			`SELECT coalesce(sum(octet_length(t::text)), 0) FROM ONLY ${table.sql} t WHERE ${where}`,
			values,
		)
	)[0]!;
	if (Number(bytes) > MAX_BYTES) {
		throw new Refusal("These rows hold more than 20 MB, which is more than one change may touch.");
	}
}

/** What identifies a row, as one text to look it up by. */
export const keyOf = (table: Table, row: Row) =>
	JSON.stringify(table.key.map((index) => row[index]));

/** Stands for a value nobody can know yet, such as the next number of a row. */
export const AUTOMATIC = Symbol("automatic");
export type Shown = (Value | typeof AUTOMATIC)[];

/** Covers the names and types of the columns too, so a changed table never passes for the same one. */
export const hashRows = (table: Table, rows: Shown[]) =>
	hashOf({
		table: table.label,
		columns: table.columns.map(({ name, type }) => [name, type]),
		key: table.key,
		rows: rows.map((row) =>
			row.map((value) => (value === AUTOMATIC ? { automatic: true } : value)),
		),
	});

/** `sent` names the columns whose new value the agent gave. Those are never hidden from the person. */
export function previewOf(
	table: Table,
	before: Row[] | null,
	after: Shown[] | null,
	sent = new Set<string>(),
): Extract<Preview, { type: "rows" }> {
	const total = (before ?? after)!.length;
	const shown = Math.min(total, PREVIEW_ROWS);
	const cells = shown * table.columns.length * (before && after ? 2 : 1);
	const longest = Math.max(40, Math.min(500, Math.floor(200_000 / cells)));
	const cut = (row: Shown | undefined, sent?: Set<string>) =>
		row?.map((value, i) => shorten(value, longest, !sent?.has(table.columns[i]!.name))) ?? null;
	return {
		type: "rows",
		table: table.label,
		columns: table.columns.map((column) => column.name),
		key: keyColumns(table).map((column) => column.name),
		changes: Array.from({ length: shown }, (_, index) => ({
			before: cut(before?.[index]),
			after: cut(after?.[index], sent),
		})),
		more: total - shown,
	};
}

function shorten(value: Shown[number], longest: number, hide: boolean): Value {
	if (value === AUTOMATIC) return "(filled in by the database)";
	if (value === null || value.length <= longest) return value;
	// The fingerprint shows that two long texts differ, even when the difference is in what was cut.
	const fingerprint = createHash("sha256").update(value).digest("hex").slice(0, 8);
	// Secrets in whole values are hidden later. One that is cut in half wouldn't be recognized any more.
	const start = hide ? hideInPart(value, 0, longest).text : value.slice(0, longest);
	return `${start.replace(/[\uD800-\uDBFF]$/, "")}… (${value.length.toLocaleString("en-US")} characters, fingerprint ${fingerprint})`;
}
