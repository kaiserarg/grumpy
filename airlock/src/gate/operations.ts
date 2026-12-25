import { z } from "zod";

/**
 * Everything an agent can ask for. There is no free command, and never will be: an operation says what
 * it wants in fields, and fixed code on the server does it.
 */
const path = z
	.string()
	.min(1)
	.max(1024)
	.regex(/^\/[^\0]*$/, "Use a full path, starting with /");
const container = z
	.string()
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/, "Use the container's name or id");
/** The name of a database in the server's own settings. Its address and password never leave the server. */
const database = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "Use a database's name");
const identifier = z.string().min(1).max(63);
const table = z.object({ schema: identifier.default("public"), name: identifier });

/** Numbers travel as text when they aren't whole, as in "12.50", so they can be signed exactly. */
const cell = z.union([z.string().max(100_000), z.number().int(), z.boolean(), z.null()]);
const row = z
	.record(identifier, cell)
	.refine((value) => Object.keys(value).length > 0, "Set at least one column");
export const conditionSchema = z.object({
	column: identifier,
	is: z.enum(["=", "!=", "<", "<=", ">", ">=", "in", "null", "not null"]),
	/** Left out for `null` and `not null`. A list for `in`. */
	value: z.union([cell, z.array(cell).min(1).max(1000)]).optional(),
});
/** All must hold. A change needs at least one, so nobody updates a whole table by leaving them out. */
const conditions = z.array(conditionSchema).max(20);

export const operationSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("host.info") }),
	z.object({ kind: z.literal("host.processes") }),
	z.object({ kind: z.literal("file.list"), path }),
	z.object({
		kind: z.literal("file.read"),
		path,
		/** Bytes from the start, or from the end when negative, as for the tail of a log. */
		offset: z.number().int().default(0),
		length: z
			.number()
			.int()
			.min(1)
			.max(256 * 1024)
			.default(64 * 1024),
	}),
	z.object({ kind: z.literal("container.list") }),
	z.object({ kind: z.literal("container.inspect"), container }),
	z.object({
		kind: z.literal("container.logs"),
		container,
		lines: z.number().int().min(1).max(2000).default(200),
	}),
	z.object({ kind: z.literal("database.schema"), database }),
	z.object({
		kind: z.literal("database.read"),
		database,
		sql: z.string().min(1).max(20_000),
	}),
	z.object({ kind: z.literal("file.write"), path, content: z.string().max(200_000) }),
	/**
	 * Replaces one piece of a file, found by its exact text. The rest stays, also the parts that were hidden
	 * from the agent. Rules that name `file.write` cover it too.
	 */
	z.object({
		kind: z.literal("file.edit"),
		path,
		find: z.string().min(1).max(50_000),
		replace: z.string().max(200_000),
	}),
	z.object({ kind: z.literal("file.delete"), path }),
	z.object({ kind: z.literal("container.start"), container }),
	z.object({ kind: z.literal("container.stop"), container }),
	z.object({ kind: z.literal("container.restart"), container }),
	z.object({
		kind: z.literal("database.update"),
		database,
		table,
		where: conditions.min(1),
		set: row,
	}),
	z.object({ kind: z.literal("database.delete"), database, table, where: conditions.min(1) }),
	z.object({
		kind: z.literal("database.insert"),
		database,
		table,
		rows: z.array(row).min(1).max(100),
	}),
	/** Puts back what an earlier operation changed. Only a person can ask for it. */
	z.object({ kind: z.literal("undo"), operationId: z.string().min(1).max(64) }),
]);
export type Operation = z.output<typeof operationSchema>;
export type OperationInput = z.input<typeof operationSchema>;
export type Kind = Operation["kind"];
export type OperationOf<K extends Kind> = Extract<Operation, { kind: K }>;
export type Cell = z.output<typeof cell>;
export type Condition = z.output<typeof conditionSchema>;

/** What each operation is. `undo` says whether it can be taken back, and is shown before approving. */
export const KINDS: Record<
	Kind,
	{ label: string; changes: boolean; undo: boolean; helper: boolean }
> = {
	// `helper`: done by the small root helper, because the connector's own user may not.
	"host.info": { label: "Look at the server", changes: false, undo: false, helper: false },
	"host.processes": { label: "List processes", changes: false, undo: false, helper: false },
	"file.list": { label: "List a folder", changes: false, undo: false, helper: true },
	"file.read": { label: "Read a file", changes: false, undo: false, helper: true },
	"container.list": { label: "List containers", changes: false, undo: false, helper: true },
	"container.inspect": { label: "Look at a container", changes: false, undo: false, helper: true },
	"container.logs": { label: "Read container logs", changes: false, undo: false, helper: true },
	"database.schema": { label: "Look at tables", changes: false, undo: false, helper: false },
	"database.read": { label: "Read rows", changes: false, undo: false, helper: false },
	"file.write": { label: "Write a file", changes: true, undo: true, helper: true },
	"file.edit": { label: "Change part of a file", changes: true, undo: true, helper: true },
	"file.delete": { label: "Delete a file", changes: true, undo: true, helper: true },
	"container.start": { label: "Start a container", changes: true, undo: true, helper: true },
	"container.stop": { label: "Stop a container", changes: true, undo: true, helper: true },
	"container.restart": { label: "Restart a container", changes: true, undo: false, helper: true },
	"database.update": { label: "Change rows", changes: true, undo: true, helper: false },
	"database.delete": { label: "Delete rows", changes: true, undo: true, helper: false },
	"database.insert": { label: "Add rows", changes: true, undo: true, helper: false },
	undo: { label: "Undo", changes: true, undo: false, helper: true },
};
