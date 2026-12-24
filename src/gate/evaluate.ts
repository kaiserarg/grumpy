import type { Json } from "./canonical.ts";
import { KINDS, type Kind, type Operation, type OperationOf } from "./operations.ts";
import { isPathPattern, matchesName, matchesPath, normalizePath } from "./paths.ts";
import {
	type Decision,
	type Evaluate,
	type Facts,
	isKnownKind,
	MAX_ROWS,
	type Outcome,
	type Policy,
	PROTECTED_PATHS,
	policySchema,
	type Rule,
	stricter,
} from "./policy.ts";
import { hashOf } from "./sign.ts";

const never = (reason: string): Decision => ({
	outcome: "never",
	critical: false,
	reason,
	ruleId: null,
});

/** The path an operation is about, as the agent wrote it. */
const pathOf = (operation: Operation) => ("path" in operation ? operation.path : null);

/** "shop/public.orders" in its three parts, or null when it isn't written that way. */
function tableParts(pattern: string) {
	const [database, rest, ...more] = pattern.split("/");
	const [schema, name, ...extra] = (rest ?? "").split(".");
	if (!database || !schema || !name || more.length || extra.length) return null;
	return { database, schema, name };
}

/**
 * Whether a kind is named by a rule: exactly, by family as in "file.*", or by naming none. Changing part of
 * a file is a way of writing it, so a rule about writing holds for that too.
 */
const namesKind = (rule: Rule, kind: Kind) =>
	rule.kinds.length === 0 ||
	rule.kinds.some(
		(named) =>
			named === "*" ||
			named === kind ||
			(named === "file.write" && kind === "file.edit") ||
			(named.endsWith(".*") && kind.startsWith(named.slice(0, -1))),
	);

/**
 * Whether the operation is about something the rule lists. A rule that lists paths and tables covers
 * both. When that can't be known, a rule that restricts applies and a rule that loosens doesn't. This is
 * the case for:
 * - a pattern that is written wrong. `policyProblems` finds these.
 * - `database.read`, which is free SQL. Views and functions can reach any table, so no reading of the
 *   text is sure. A restricting rule on one table therefore holds for every query on that database. To
 *   only protect a table from changes, name the changing kinds in the rule.
 * - a container asked for by id, when the rule has names.
 */
function namesTarget(rule: Rule, operation: Operation) {
	const { paths, tables, containers } = rule;
	if (!paths && !tables && !containers) return true;
	const restricts = rule.outcome !== "run";

	const path = pathOf(operation);
	if (path !== null) {
		const clean = normalizePath(path);
		return (paths ?? []).some((pattern) =>
			clean !== null && isPathPattern(pattern) ? matchesPath(pattern, clean) : restricts,
		);
	}
	if ("database" in operation) {
		return (tables ?? []).some((pattern) => {
			const parts = tableParts(pattern);
			if (!parts) return restricts;
			if (!matchesName(parts.database, operation.database)) return false;
			if ("table" in operation) {
				return (
					matchesName(parts.schema, operation.table.schema) &&
					matchesName(parts.name, operation.table.name)
				);
			}
			const wholeDatabase = parts.schema === "*" && parts.name === "*";
			return wholeDatabase || (operation.kind === "database.read" && restricts);
		});
	}
	if ("container" in operation) {
		const { container } = operation;
		const isId = /^[0-9a-f]{12,64}$/.test(container);
		return (containers ?? []).some(
			(pattern) => matchesName(pattern, container) || (isId && restricts),
		);
	}
	return false;
}

/** From one hour to another in UTC, without the last. The same hour twice is the whole day. */
function withinHours({ from, to }: NonNullable<Rule["hours"]>, now: number) {
	const hour = new Date(now).getUTCHours();
	if (from === to) return true;
	return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Until the rows are counted this is false. The change is decided again when they are. */
function withinRows({ maxRows, outcome }: Rule, rows: number | null, lately: number) {
	if (maxRows === undefined) return true;
	if (rows === null || !(rows >= 0)) return false;
	return (outcome === "run" ? rows + lately : rows) <= maxRows;
}

const matches = (rule: Rule, operation: Operation, facts: Facts, rows: number | null) =>
	namesKind(rule, operation.kind) &&
	namesTarget(rule, operation) &&
	withinRows(rule, rows, facts.rowsLately ?? 0) &&
	(rule.hours === undefined || withinHours(rule.hours, facts.now));

const REASONS: Record<Outcome, (id: string) => string> = {
	run: (id) => `Rule "${id}" lets this run without asking`,
	approve: (id) => `Rule "${id}" says a person must approve this`,
	never: (id) => `Rule "${id}" never allows this`,
};

const byDefault = (kind: Kind): Decision =>
	KINDS[kind].changes
		? { outcome: "approve", critical: false, reason: "Changes wait for a person", ruleId: null }
		: { outcome: "run", critical: false, reason: "Looking is allowed", ruleId: null };

/**
 * What one set of rules says. The strictest matching rule wins, in whatever order they are written. When
 * none matches, looking runs and changes wait. Some things hold whatever the rules say: protected paths and
 * paths with two readings never, over MAX_ROWS never, and undo always waits for a person.
 *
 * The policy must have been through `policySchema`. For undo use `joinUndo`: from here only the id of what
 * is undone is known, so rules about paths, tables and containers can't apply to it.
 */
export const evaluate: Evaluate = (policy, operation, facts) => {
	const { kind } = operation;
	if (!isKnownKind(kind)) return never("This server doesn't know that operation");

	const path = pathOf(operation);
	if (path !== null) {
		const clean = normalizePath(path);
		if (clean === null) {
			return never('Write the full path without "..", ".", "//" or hidden characters');
		}
		if (PROTECTED_PATHS.some((pattern) => matchesPath(pattern, clean))) {
			return never(`${clean} is protected. No rule and no approval opens it`);
		}
	}

	// An insert brings its rows along, so they are known before anybody counts.
	const rows =
		kind === "database.insert" ? Math.max(operation.rows.length, facts.rows ?? 0) : facts.rows;
	if (KINDS[kind].changes && rows !== null && !(rows <= MAX_ROWS)) {
		const limit = MAX_ROWS.toLocaleString("en-US");
		return never(
			`This touches ${rows.toLocaleString("en-US")} rows. The limit is ${limit} rows, also with approval`,
		);
	}

	const decisions = policy.rules
		.filter((rule) => !(kind === "undo" && rule.outcome === "run"))
		.filter((rule) => matches(rule, operation, facts, rows))
		.map(
			(rule): Decision => ({
				outcome: rule.outcome,
				critical: rule.outcome === "approve" && rule.critical,
				reason: REASONS[rule.outcome](rule.id),
				ruleId: rule.id,
			}),
		);
	if (decisions.length > 0) return decisions.reduce(strictest);
	// Says why the same change ran a moment ago and waits now.
	const usedUp = facts.rowsLately
		? policy.rules.find(
				(rule) =>
					rule.outcome === "run" &&
					kind !== "undo" &&
					matches(rule, operation, { ...facts, rowsLately: 0 }, rows),
			)
		: undefined;
	return usedUp
		? {
				...byDefault(kind),
				reason: `Rule "${usedUp.id}" lets ${usedUp.maxRows} rows an hour change without asking. ${facts.rowsLately} did, so a person must approve this`,
			}
		: byDefault(kind);
};

/** `stricter`, but when both say the same, the one that explains more gives the reason. */
function strictest(a: Decision, b: Decision) {
	const weight = (decision: Decision) =>
		(decision.critical ? 2 : 0) + (decision.ruleId === null ? 0 : 1);
	return weight(b) > weight(a) ? stricter(b, a) : stricter(a, b);
}

/**
 * The server's own file and the service's rules together: the stricter answer. Each has its defaults, so a
 * change runs without asking only if both have a rule that lets it.
 */
export const join = (
	serverPolicy: Policy,
	servicePolicy: Policy,
	operation: Operation,
	facts: Facts,
): Decision =>
	strictest(evaluate(serverPolicy, operation, facts), evaluate(servicePolicy, operation, facts));

/**
 * `join` for an undo, given the operation it takes back. What is never allowed or critical for that one is
 * so for undoing it too, because undoing changes the same thing. It always waits for a person.
 */
export const joinUndo = (
	serverPolicy: Policy,
	servicePolicy: Policy,
	undo: OperationOf<"undo">,
	original: Operation,
	facts: Facts,
): Decision =>
	strictest(
		join(serverPolicy, servicePolicy, undo, facts),
		join(serverPolicy, servicePolicy, original, facts),
	);

/** Hash of the server's own file, or with a second policy of the two joined, as a plan has it. */
export const policyHash = (serverPolicy: Policy, servicePolicy?: Policy) => {
	const parsed = [serverPolicy, ...(servicePolicy ? [servicePolicy] : [])].map((policy) =>
		policySchema.parse(policy),
	);
	return hashOf((servicePolicy ? parsed : parsed[0]) as Json);
};

/** What is wrong in rules that are valid by their schema, in words, for whoever writes them. */
export function policyProblems(policy: Policy): string[] {
	const problems: string[] = [];
	const seen = new Set<string>();
	for (const rule of policy.rules) {
		const say = (problem: string) => problems.push(`Rule "${rule.id}": ${problem}`);
		if (seen.has(rule.id)) say("another rule has the same id");
		seen.add(rule.id);
		for (const named of rule.kinds) {
			const known =
				named === "*" ||
				isKnownKind(named) ||
				(named.endsWith(".*") &&
					Object.keys(KINDS).some((kind) => kind.startsWith(named.slice(0, -1))));
			if (!known) say(`there is no operation "${named}"`);
		}
		for (const pattern of rule.paths ?? []) {
			if (!isPathPattern(pattern)) say(`"${pattern}" isn't a full path, such as /srv/app/**`);
		}
		for (const pattern of rule.tables ?? []) {
			if (!tableParts(pattern)) say(`write "${pattern}" as database/schema.table`);
		}
		const lists = [rule.paths, rule.tables, rule.containers].filter((list) => list !== undefined);
		if (lists.length > 0 && lists.every((list) => list.length === 0)) {
			say("its list is empty, so it never applies");
		}
		if (rule.critical && rule.outcome !== "approve") say('"critical" only works with "approve"');
	}
	return problems;
}
