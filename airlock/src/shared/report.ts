import { KINDS } from "../gate/operations";
import type { OperationRecord, OperationState } from "../gate/records";

/** One line of a client report: a change, or anything that was refused. Never what was in it. */
export type ReportLine = {
	id: string;
	at: number;
	server: string;
	what: string;
	askedBy: string;
	state: OperationState;
	/** Who approved or denied it. Null when a rule decided, or nobody has yet. */
	decidedBy: string | null;
	isUndo: boolean;
	undone: boolean;
};

export type ReportCounts = {
	/** Looking at something, which changes nothing. */
	looks: number;
	/** Changes that were made, without undos. */
	made: number;
	/** Of `made`: those a person approved, and those that a rule let through. */
	approved: number;
	byRule: number;
	undone: number;
	denied: number;
	/** By a rule or a limit, looks included. */
	refused: number;
	expired: number;
	failed: number;
	/** Still waiting or running. */
	open: number;
};

export type Report = {
	/** "2026-12". Months are in UTC. */
	month: string;
	counts: ReportCounts;
	/** Oldest first. */
	lines: ReportLine[];
	/** Lines that didn't fit. They are in `counts`. */
	more: number;
};

/** The first moment of a month such as "2026-12" and of the next one, or null when it isn't a month. */
export function monthRange(month: string) {
	const [, year, number] = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(month) ?? [];
	if (!year || !number) return null;
	return { since: Date.UTC(+year, +number - 1), until: Date.UTC(+year, +number) };
}

/** The month a time is in, and the ones before it: ["2026-12", "2026-11"]. */
export function monthsUntil(now: number, count: number) {
	const date = new Date(now);
	return Array.from({ length: count }, (_, back) =>
		new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - back)).toISOString().slice(0, 7),
	);
}

/** Lines in one report. A longer list helps nobody on paper. */
export const MAX_LINES = 1000;

/** Makes the report from a month's operations, in any order. */
export function makeReport(month: string, operations: OperationRecord[]): Report {
	const counts: ReportCounts = {
		looks: 0,
		made: 0,
		approved: 0,
		byRule: 0,
		undone: 0,
		denied: 0,
		refused: 0,
		expired: 0,
		failed: 0,
		open: 0,
	};
	const lines: ReportLine[] = [];
	for (const record of operations) {
		const { operation, state, decidedBy } = record;
		const isUndo = operation.kind === "undo";
		const { changes } = KINDS[operation.kind];
		if (state === "refused") counts.refused++;
		else if (!changes) counts.looks++;
		else if (state === "denied") counts.denied++;
		else if (state === "expired") counts.expired++;
		else if (state === "failed") counts.failed++;
		else if (state !== "done") counts.open++;
		else if (isUndo) counts.undone++;
		else {
			counts.made++;
			if (decidedBy) counts.approved++;
			else counts.byRule++;
		}
		if (!changes && state !== "refused") continue;
		lines.push({
			id: record.id,
			at: record.createdAt,
			server: record.serverName,
			what: record.summary,
			askedBy: record.askedBy,
			state,
			decidedBy,
			isUndo,
			undone: record.undoneBy !== null,
		});
	}
	lines.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
	return {
		month,
		counts,
		lines: lines.slice(0, MAX_LINES),
		more: Math.max(0, lines.length - MAX_LINES),
	};
}
