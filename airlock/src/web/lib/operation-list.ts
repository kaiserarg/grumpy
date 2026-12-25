import { KINDS } from "../../gate/operations";
import type { OperationRecord, OperationState } from "../../gate/records";

/** Lists of operations, kept right while changes and pages arrive in any order. Newest first. */
export type OperationFilter = {
	/** Empty or left out means all. */
	states?: OperationState[];
	serverId?: string;
	/** Without what only looks, which is most of what agents do. */
	changes?: boolean;
	/** An agent's token. The service filters by `id`; changes that arrive live are told apart by `name`. */
	agent?: { id: string; name: string };
};
export type OperationsPage = { operations: OperationRecord[]; more: boolean };

export function matches(
	operation: OperationRecord,
	{ states, serverId, changes, agent }: OperationFilter,
) {
	return (
		(!states?.length || states.includes(operation.state)) &&
		(!changes || KINDS[operation.operation.kind].changes) &&
		(!serverId || operation.serverId === serverId) &&
		// An undo is asked for by a person, who may have the same name as an agent.
		(!agent || (operation.askedBy === agent.name && operation.operation.kind !== "undo"))
	);
}

/** Whether `next` says something newer than `known` does, or the same again. */
export const isCurrent = (known: OperationRecord | undefined, next: OperationRecord) =>
	!known || next.updatedAt >= known.updatedAt;

/** The list after one operation changed or was added. */
export function applyChange(
	page: OperationsPage,
	changed: OperationRecord,
	filter: OperationFilter,
): OperationsPage {
	const { operations, more } = page;
	const at = operations.findIndex(({ id }) => id === changed.id);
	if (!isCurrent(operations[at], changed)) return page;
	if (!matches(changed, filter)) {
		return at < 0 ? page : { more, operations: operations.toSpliced(at, 1) };
	}
	if (at >= 0) return { more, operations: operations.with(at, changed) };
	const before = operations.findIndex(({ createdAt }) => createdAt <= changed.createdAt);
	if (before >= 0) return { more, operations: operations.toSpliced(before, 0, changed) };
	// Older than all that is loaded: it comes with its own page, if there is one.
	return more ? page : { more, operations: [...operations, changed] };
}

/** `older` below `page`, without repeating what moved from one to the other in the meantime. */
export function append(page: OperationsPage, older: OperationsPage): OperationsPage {
	const known = new Set(page.operations.map(({ id }) => id));
	return {
		more: older.more,
		operations: [...page.operations, ...older.operations.filter(({ id }) => !known.has(id))],
	};
}

/**
 * A freshly loaded first page, with the older ones that were already there below it. They are dropped if
 * so much happened that the two don't meet, because the list would have a gap that nobody can see.
 */
export function refreshed(old: OperationsPage | undefined, first: OperationsPage): OperationsPage {
	const last = first.operations.at(-1);
	if (!old || !last || !first.more) return first;
	const at = old.operations.findIndex(({ id }) => id === last.id);
	return at < 0 ? first : append(first, { ...old, operations: old.operations.slice(at + 1) });
}

/**
 * One operation after a change that arrived live. Those come without the plan and without output, so what is
 * known is kept, as long as it is about the same plan.
 */
export function withNews(known: OperationRecord, news: OperationRecord): OperationRecord {
	if (news.id !== known.id || !isCurrent(known, news)) return known;
	const samePlan = news.planHash === known.planHash;
	return {
		...news,
		plan: news.plan ?? (samePlan ? known.plan : null),
		answer: news.answer ?? (news.state === known.state ? known.answer : null),
	};
}
