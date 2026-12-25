import type { Look } from "../executor.ts";
import { READ_BYTES, reading } from "./read.ts";

/** Only what the reading role may read. Not column defaults or view definitions: they can hold secrets. */
const COLUMNS = `
SELECT format('%I.%I', n.nspname, c.relname) AS "table",
	CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END AS kind,
	CASE WHEN c.reltuples >= 0 AND c.relkind IN ('r', 'p', 'm') THEN c.reltuples::bigint END AS rows,
	quote_ident(a.attname) AS "column", format_type(a.atttypid, a.atttypmod) AS type,
	CASE WHEN a.attnotnull THEN 'yes' END AS required,
	CASE WHEN EXISTS (SELECT FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY (i.indkey))
		THEN 'yes' END AS key,
	(SELECT string_agg(format('%s(%I)', f.confrelid::regclass, r.attname), ', ')
		FROM pg_constraint f CROSS JOIN unnest(f.conkey, f.confkey) AS pair(here, there)
		JOIN pg_attribute r ON r.attrelid = f.confrelid AND r.attnum = pair.there
		WHERE f.conrelid = c.oid AND f.contype = 'f' AND pair.here = a.attnum) AS refers,
	(SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = a.atttypid) AS choices
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
	AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
	AND has_schema_privilege(n.oid, 'USAGE') AND has_column_privilege(c.oid, a.attnum, 'SELECT')
ORDER BY n.nspname, c.relname, a.attnum
LIMIT 10000`;

type Column = Record<"table" | "kind" | "column" | "type", string> &
	Record<"rows" | "required" | "key" | "refers" | "choices", string | null>;

export const readSchema: Look<"database.schema"> = ({ database }, context) =>
	reading(database, context, async (client) => {
		// Names in the answer are then always complete, whatever the role's own search_path.
		await client.query("SET LOCAL search_path = pg_catalog");
		const { rows } = await client.query<Column>(COLUMNS);
		const lines: string[] = [];
		let table = "";
		let size = 0;
		let truncated = rows.length === 10_000;
		for (const row of rows) {
			const added: string[] = [];
			if (row.table !== table) {
				const about = row.rows === null ? row.kind : `${row.kind}, about ${row.rows} rows`;
				added.push(`${table ? "\n" : ""}${row.table} (${about})`);
			}
			const facts = [
				row.type,
				row.key ? "primary key" : row.required && "not null",
				row.refers && `refers to ${row.refers}`,
				row.choices && `one of ${row.choices}`,
			];
			added.push(`  ${row.column}: ${facts.filter(Boolean).join(", ")}`);
			size += added.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);
			if (size > READ_BYTES) {
				truncated = true;
				break;
			}
			table = row.table;
			lines.push(...added);
		}
		const text = lines.join("\n") || "There are no tables that the reading role may read.";
		return { type: "text", text, truncated, hidden: 0 };
	});
