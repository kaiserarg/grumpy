import type { Answer, Approval } from "../../gate/messages";
import type { Operation } from "../../gate/operations";
import type { Policy } from "../../gate/policy";
import { type OperationRecord, type OperationState, WAITING_TIME } from "../../gate/records";
import type { Signed } from "../../gate/sign";
import { withoutContents } from "./ask";

/** SQLite only uses an index with a condition for a query that says the same, word for word. */
const IS_CHANGE = `operation ->> 'kind' NOT IN ('host.info', 'host.processes', 'file.list', 'file.read',
	'container.list', 'container.inspect', 'container.logs', 'database.schema', 'database.read')`;

export const MIGRATIONS = [
	`
	CREATE TABLE operations (
		id TEXT PRIMARY KEY,
		server_id TEXT NOT NULL,
		server_name TEXT NOT NULL,
		asked_by TEXT NOT NULL,
		-- The token or person that asked, so an agent only sees its own.
		asker_id TEXT NOT NULL,
		operation TEXT NOT NULL,
		-- The service's rules when it was asked, until the server has answered.
		policy TEXT,
		state TEXT NOT NULL,
		summary TEXT NOT NULL,
		plan TEXT,
		plan_hash TEXT,
		approval TEXT,
		answer TEXT,
		-- The server's last word on it. Set once.
		answer_id TEXT,
		decided_by TEXT,
		decided_by_id TEXT,
		undoable INTEGER NOT NULL DEFAULT 0,
		undone_by TEXT,
		undoes TEXT,
		-- What the server must still be told: 'ask', 'approved' or 'denied'. Sent again when it reconnects.
		pending TEXT,
		-- 1 while anything is still due soon: an answer, a message, or an output to delete.
		open INTEGER,
		-- 1 once the plan and the contents are deleted.
		cleared INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX operations_recent ON operations(created_at);
	CREATE INDEX operations_open ON operations(server_id) WHERE open = 1;
	CREATE INDEX operations_full ON operations(created_at) WHERE cleared = 0;
	-- The highest sequence number sent to and seen from each server.
	CREATE TABLE sequences (server_id TEXT PRIMARY KEY, sent INTEGER NOT NULL, seen INTEGER NOT NULL);
	`,
	// Agents mostly look, so the few changes would be hard to find among a long history.
	`CREATE INDEX operations_changes ON operations(created_at) WHERE ${IS_CHANGE}`,
];

export type Pending = "ask" | "approved" | "denied";
export type Row = {
	id: string;
	server_id: string;
	server_name: string;
	asked_by: string;
	asker_id: string;
	operation: string;
	policy: string | null;
	state: OperationState;
	summary: string;
	plan: string | null;
	plan_hash: string | null;
	approval: string | null;
	answer: string | null;
	answer_id: string | null;
	decided_by: string | null;
	decided_by_id: string | null;
	undoable: number;
	undone_by: string | null;
	undoes: string | null;
	pending: Pending | null;
	open: number | null;
	cleared: number;
	created_at: number;
	updated_at: number;
};

/** States in which something can still happen. */
export const UNSETTLED: OperationState[] = ["sent", "waiting", "approved"];

export const hasOutput = (answer: Answer | null) =>
	answer?.state === "done" && answer.output.type !== "nothing";

/** A record as the app's API gives it. `slim` leaves out the plan and what a look found. */
export function toRecord(row: Row, slim = false): OperationRecord {
	const answer: Answer | null = row.answer && JSON.parse(row.answer);
	return {
		id: row.id,
		serverId: row.server_id,
		serverName: row.server_name,
		askedBy: row.asked_by,
		operation: slim ? withoutContents(JSON.parse(row.operation)) : JSON.parse(row.operation),
		state: row.state,
		summary: row.summary,
		plan: slim || !row.plan ? null : JSON.parse(row.plan),
		planHash: row.plan_hash,
		answer: slim && answer?.state === "done" ? { ...answer, output: { type: "nothing" } } : answer,
		decidedBy: row.decided_by,
		undoable: Boolean(row.undoable),
		undoneBy: row.undone_by,
		undoes: row.undoes,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export type Filter = {
	askerId?: string;
	serverId?: string;
	/** Leaves out what only looks, which is most of what agents do. */
	changes?: boolean;
	states?: OperationState[];
	/** Only older than this operation. */
	before?: string;
	/** Asked for from this time on, and before that one. */
	since?: number;
	until?: number;
	/** 50 unless it says more, up to 1000. */
	limit?: number;
};

/** Without this SQLite may walk through the whole history instead, to save itself the sorting. */
const OPEN = "INDEXED BY operations_open";

/** What the Gate keeps. Everything here is synchronous, so nothing else can happen halfway. */
export class Store {
	constructor(private sql: SqlStorage) {}

	private rows = (sql: string, ...values: SqlStorageValue[]) =>
		this.sql.exec<Row>(sql, ...values).toArray();

	insert(row: {
		id: string;
		server: { id: string; name: string };
		asker: { id: string; name: string };
		operation: Operation;
		policy: Policy;
		summary: string;
		now: number;
	}) {
		const undoes = row.operation.kind === "undo" ? row.operation.operationId : null;
		this.sql.exec(
			`INSERT INTO operations (id, server_id, server_name, asked_by, asker_id, operation, policy, state,
				summary, undoes, pending, open, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, 'ask', 1, ?, ?)`,
			row.id,
			row.server.id,
			row.server.name,
			row.asker.name,
			row.asker.id,
			JSON.stringify(row.operation),
			JSON.stringify(row.policy),
			row.summary,
			undoes,
			row.now,
			row.now,
		);
	}

	get = (id: string): Row | null =>
		this.rows("SELECT * FROM operations WHERE id = ?", id)[0] ?? null;

	list({ askerId, serverId, changes, states, before, since, until, limit = 50 }: Filter) {
		const where: string[] = [];
		const values: SqlStorageValue[] = [];
		const add = (sql: string, ...more: SqlStorageValue[]) => {
			where.push(sql);
			values.push(...more);
		};
		if (askerId) add("asker_id = ?", askerId);
		if (serverId) add("server_id = ?", serverId);
		// SQLite would go through the whole history by itself, and screens ask for what waits all the time.
		const isOpen = states?.every((state) => UNSETTLED.includes(state));
		const index = isOpen ? "operations_open" : changes ? "operations_changes" : null;
		if (isOpen) add("open = 1");
		if (states) add("state IN (SELECT value FROM json_each(?))", JSON.stringify(states));
		if (changes) add(IS_CHANGE);
		if (since !== undefined) add("created_at >= ?", since);
		if (until !== undefined) add("created_at < ?", until);
		if (before) {
			const last = this.sql
				.exec<{ at: number; row: number }>(
					"SELECT created_at AS at, rowid AS row FROM operations WHERE id = ?",
					before,
				)
				.toArray()[0];
			if (!last) return [];
			add("created_at <= ? AND (created_at, rowid) < (?, ?)", last.at, last.at, last.row);
		}
		return this.rows(
			`SELECT * FROM operations ${index ? `INDEXED BY ${index}` : ""} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
			 ORDER BY created_at DESC, rowid DESC LIMIT ?`,
			...values,
			Math.min(limit, 1000),
		);
	}

	/** Changes a row, and works out whether anything is still due. */
	update(row: Row, change: Partial<Row>): Row {
		const next = { ...row, ...change };
		const due =
			UNSETTLED.includes(next.state) ||
			next.pending !== null ||
			hasOutput(next.answer && JSON.parse(next.answer));
		next.open = due ? 1 : null;
		const columns = (Object.keys(next) as (keyof Row)[]).filter((key) => next[key] !== row[key]);
		if (columns.length) {
			this.sql.exec(
				`UPDATE operations SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
				...columns.map((column) => next[column]),
				row.id,
			);
		}
		return next;
	}

	open = () => this.rows(`SELECT * FROM operations ${OPEN} WHERE open = 1 ORDER BY rowid`);
	pendingFor = (serverId: string) =>
		this.rows(
			`SELECT * FROM operations ${OPEN}
			 WHERE open = 1 AND server_id = ? AND pending IS NOT NULL ORDER BY rowid`,
			serverId,
		);
	/** How many are open, not counting undos, and how many of them one asker has. */
	countUnsettled = (askerId: string) =>
		this.sql
			.exec<{ all: number; own: number }>(
				`SELECT count(*) AS "all", count(CASE WHEN asker_id = ? THEN 1 END) AS own FROM operations ${OPEN}
				 WHERE open = 1 AND state IN ('sent', 'waiting', 'approved') AND undoes IS NULL`,
				askerId,
			)
			.one();
	countWaiting = () =>
		this.sql
			.exec<{ count: number }>(
				`SELECT count(*) AS count FROM operations ${OPEN} WHERE open = 1 AND state = 'waiting'`,
			)
			.one().count;
	openUndoOf = (id: string) =>
		this.rows(
			`SELECT * FROM operations ${OPEN}
			 WHERE open = 1 AND undoes = ? AND state IN ('sent', 'waiting', 'approved')`,
			id,
		)[0];

	/** Removes plans and contents of what is settled and older than a day. */
	clearContents(now: number) {
		const old = this.rows(
			`SELECT * FROM operations INDEXED BY operations_full WHERE cleared = 0 AND created_at <= ?
			 AND state NOT IN ('sent', 'waiting', 'approved')`,
			now - WAITING_TIME,
		);
		for (const row of old) {
			const answer: Answer | null = row.answer && JSON.parse(row.answer);
			this.update(row, {
				operation: JSON.stringify(withoutContents(JSON.parse(row.operation))),
				policy: null,
				plan: null,
				approval: null,
				answer: hasOutput(answer) ? withoutOutput(answer) : row.answer,
				cleared: 1,
			});
		}
	}

	oldest = (onlyFull: boolean) =>
		this.sql
			.exec<{ at: number | null }>(
				`SELECT min(created_at) AS at FROM operations ${onlyFull ? "INDEXED BY operations_full WHERE cleared = 0" : ""}`,
			)
			.one().at;
	deleteBefore(time: number) {
		this.sql.exec(
			"DELETE FROM operations WHERE created_at < ? AND state NOT IN ('sent', 'waiting', 'approved')",
			time,
		);
	}
	deleteServer(serverId: string) {
		this.sql.exec("DELETE FROM operations WHERE server_id = ?", serverId);
		this.sql.exec("DELETE FROM sequences WHERE server_id = ?", serverId);
	}
	/** The ids stay, and lead to nobody once the account is gone. */
	forgetName(personId: string) {
		this.sql.exec("UPDATE operations SET asked_by = ? WHERE asker_id = ?", DELETED, personId);
		this.sql.exec(
			"UPDATE operations SET decided_by = ? WHERE decided_by_id = ?",
			DELETED,
			personId,
		);
	}

	sequences = (serverId: string) =>
		this.sql
			.exec<{ sent: number; seen: number }>(
				"SELECT sent, seen FROM sequences WHERE server_id = ?",
				serverId,
			)
			.toArray()[0] ?? { sent: 0, seen: 0 };
	/** Only ever raises them. */
	raise(serverId: string, { sent = 0, seen = 0 }: { sent?: number; seen?: number }) {
		this.sql.exec(
			`INSERT INTO sequences (server_id, sent, seen) VALUES (?, ?, ?) ON CONFLICT (server_id)
			 DO UPDATE SET sent = max(sent, excluded.sent), seen = max(seen, excluded.seen)`,
			serverId,
			sent,
			seen,
		);
	}
}

const DELETED = "Someone who left";

export const withoutOutput = (answer: Answer | null) =>
	JSON.stringify({ ...answer, output: { type: "nothing" } });

export const approvalOf = (row: Row): Signed<Approval> | null =>
	row.approval && JSON.parse(row.approval);
