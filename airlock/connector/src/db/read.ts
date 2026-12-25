import pg from "pg";
import type { Output } from "../../../src/gate/messages.ts";
import { type Look, Refusal } from "../executor.ts";
import { withClient } from "./connect.ts";

export const READ_SECONDS = 10;
export const READ_ROWS = 500;
export const READ_BYTES = 256 * 1024;
/** What may come over the wire before we hang up: one value can be a gigabyte. */
const WIRE_BYTES = 4 * 1024 * 1024;

/** Extensions whose functions act outside the transaction, where READ ONLY and ROLLBACK don't reach. */
const REACHING_EXTENSIONS = ["dblink", "http", "pg_net", "pg_cron", "pg_background", "adminpack"];
const REACHING_FUNCTIONS = [
	"pg_read_file",
	"pg_read_binary_file",
	"pg_ls_dir",
	"pg_stat_file",
	"pg_file_write",
	"lo_import",
	"lo_export",
	"pg_reload_conf",
	"pg_switch_wal",
	"pg_create_restore_point",
	"pg_promote",
];
const REACHING_ROLES = [
	"pg_write_all_data",
	"pg_read_server_files",
	"pg_write_server_files",
	"pg_execute_server_program",
	"pg_signal_backend",
	"pg_maintain",
	"pg_checkpoint",
	"pg_create_subscription",
];

/** Looks at the role itself and at every role it could switch to with SET ROLE. */
const ROLE_PROBLEMS = `
WITH mine AS (
	SELECT * FROM pg_catalog.pg_roles WHERE pg_catalog.pg_has_role(session_user, oid, 'MEMBER')
), tables AS (
	SELECT c.oid, c.relowner, format('%I.%I', n.nspname, c.relname) AS name
	FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
	WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
		AND n.nspname !~ '^pg_(toast|temp)'
)
SELECT problem FROM (
	SELECT 1 AS n, 'is a superuser' AS problem FROM mine WHERE rolsuper
	UNION ALL SELECT 2, 'can create roles' FROM mine WHERE rolcreaterole
	UNION ALL SELECT 3, 'can create databases' FROM mine WHERE rolcreatedb
	UNION ALL SELECT 4, 'can copy the whole server (replication)' FROM mine WHERE rolreplication
	UNION ALL SELECT 5, 'is a member of ' || rolname FROM mine WHERE rolname = ANY ($1)
	UNION ALL SELECT 6, 'owns the database' FROM mine JOIN pg_catalog.pg_database d ON d.datdba = mine.oid
		WHERE d.datname = current_database()
	UNION ALL (SELECT 7, 'owns ' || t.name FROM mine JOIN tables t ON t.relowner = mine.oid ORDER BY 2 LIMIT 3)
	UNION ALL (SELECT DISTINCT 8, 'can change ' || t.name FROM mine CROSS JOIN tables t
		WHERE pg_catalog.has_table_privilege(mine.oid, t.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
			OR pg_catalog.has_any_column_privilege(mine.oid, t.oid, 'INSERT, UPDATE')
		ORDER BY 2 LIMIT 3)
	UNION ALL (SELECT DISTINCT 9, 'can run ' || p.proname || ', which reaches outside the database'
		FROM mine CROSS JOIN pg_catalog.pg_proc p
		LEFT JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
		LEFT JOIN pg_catalog.pg_extension e ON d.refclassid = 'pg_catalog.pg_extension'::regclass AND e.oid = d.refobjid
		WHERE ((p.pronamespace = 'pg_catalog'::regnamespace AND p.proname = ANY ($2)) OR e.extname = ANY ($3))
			AND p.prorettype <> 'trigger'::regtype
			AND pg_catalog.has_function_privilege(mine.oid, p.oid, 'EXECUTE')
		ORDER BY 2 LIMIT 3)
) found GROUP BY problem ORDER BY min(n), problem`;

/** Why this role can't be the reading role. Empty when it can. */
async function roleProblems(client: pg.Client) {
	// A role can be set up to look in other schemas first, where somebody made their own has_table_privilege.
	await client.query("SET search_path = pg_catalog");
	const { rows } = await client.query<{ problem: string }>(ROLE_PROBLEMS, [
		REACHING_ROLES,
		REACHING_FUNCTIONS,
		REACHING_EXTENSIONS,
	]);
	await client.query("RESET search_path");
	return rows.map((row) => row.problem);
}

/** For when the connector starts. The same is checked again before every read, because grants change. */
export const checkReadingRole = (readUrl: string) =>
	withClient(readUrl, { seconds: READ_SECONDS }, roleProblems);

/**
 * Runs `work` as the reading role, in a transaction that can't write and is always rolled back.
 *
 * READ ONLY stops every change to tables and sequences, also from inside functions. It doesn't stop what
 * leaves no trace in the transaction: holding advisory locks for up to ten seconds, using processor time and
 * memory, ending other sessions of this same role, a message to logical replication, and whatever a SECURITY DEFINER function or an unknown
 * extension of the customer's own does outside the database.
 */
export async function reading<T>(
	name: string,
	context: { settings: { databases: Record<string, { readUrl: string }> }; signal?: AbortSignal },
	work: (client: pg.Client) => Promise<T>,
): Promise<T> {
	const { databases } = context.settings;
	const database = Object.hasOwn(databases, name) ? databases[name] : undefined;
	if (!database)
		throw new Refusal(
			`This server has no database called ${name}. It has: ${Object.keys(databases).join(", ") || "none"}`,
		);
	return withClient(
		database.readUrl,
		{ signal: context.signal, seconds: READ_SECONDS },
		async (client) => {
			// If our own cancel can't get through, the database stops by itself.
			await client.query("SELECT pg_catalog.set_config('statement_timeout', $1, false)", [
				`${READ_SECONDS}s`,
			]);
			await client.query("SET lock_timeout = '2s'");
			await client.query("BEGIN READ ONLY");
			const problems = await roleProblems(client);
			if (problems.length)
				throw new Refusal(
					`The reading role for ${name} can do more than read, so nothing was read. It ${problems.join("; it ")}.`,
				);
			const result = await work(client);
			await client.query("ROLLBACK").catch(() => {});
			return result;
		},
	);
}

/** One SELECT, WITH, VALUES or TABLE. A cursor takes nothing else, and no changes inside WITH. */
export const readDatabase: Look<"database.read"> = ({ database, sql }, context) =>
	reading(database, context, async (client) => {
		const declare = "DECLARE airlock_read NO SCROLL CURSOR FOR ";
		try {
			// `extended` takes one statement only, so nothing can follow the SELECT.
			await client.query({ text: declare + sql, queryMode: "extended" } as pg.QueryConfig);
			return await fetchRows(client);
		} catch (error) {
			throw explain(error, declare.length);
		}
	});

/**
 * Fetches a few rows at a time. The database puts one FETCH together completely before it sends any of it,
 * so each asks for no more than should fit, going by the rows so far.
 */
async function fetchRows(client: pg.Client): Promise<Output> {
	const rows: (string | null)[][] = [];
	let columns: string[] | undefined;
	let size = 0;
	let largest = 1;
	const answer = (truncated: boolean): Output => {
		if (truncated && !rows.length)
			throw new Refusal(
				`The first row is larger than ${READ_BYTES / 1024} KB. Ask for fewer columns, or part of a value with left().`,
			);
		return { type: "rows", columns: columns ?? [], rows, truncated, hidden: 0 };
	};
	for (let count = 1; ; count *= 2) {
		// One row more than the limit, to know whether there are more.
		const fits = Math.ceil((READ_BYTES - size) / largest);
		const ask = Math.max(1, Math.min(count, fits, READ_ROWS + 1 - rows.length));
		const batch = await fetchSome(client, ask);
		if (!batch) return answer(true);
		if (!columns) {
			columns = batch.fields.map((field) => field.name);
			size = sizeOf(columns);
		}
		for (const row of batch.rows) {
			largest = Math.max(largest, sizeOf(row));
			size += sizeOf(row);
			if (size > READ_BYTES || rows.length === READ_ROWS) return answer(true);
			rows.push(row);
		}
		if (batch.rows.length < ask) return answer(false);
	}
}

const sizeOf = (row: (string | null)[]) =>
	row.reduce((sum, value) => sum + Buffer.byteLength(value ?? "") + 4, 0);

/** Null when it hung up because far too much came: one value can be a gigabyte. */
async function fetchSome(client: pg.Client, count: number) {
	// biome-ignore lint/suspicious/noExplicitAny: the socket isn't in the types
	const { stream } = (client as any).connection;
	const start = stream.bytesRead;
	let flood = false;
	const weigh = () => {
		if (stream.bytesRead - start <= WIRE_BYTES) return;
		flood = true;
		stream.destroy();
	};
	stream.on("data", weigh);
	try {
		const ask: pg.QueryArrayConfig = {
			text: `FETCH FORWARD ${count} FROM airlock_read`,
			rowMode: "array",
		};
		return await client.query<(string | null)[]>(ask);
	} catch (error) {
		if (flood) return null;
		throw error;
	} finally {
		stream.off("data", weigh);
	}
}

/** The database's own words help an agent fix its query. They hold nothing about the server. */
function explain(error: unknown, offset: number) {
	if (!(error instanceof pg.DatabaseError)) return error;
	const position = Number(error.position) - offset;
	const at = position > 0 ? ` (at character ${position})` : "";
	const hint =
		error.code === "42601"
			? ". Only one SELECT, WITH, VALUES or TABLE statement can be read"
			: error.hint
				? `. ${error.hint}`
				: "";
	return new Error(`The database said: ${error.message}${at}${hint}`);
}
