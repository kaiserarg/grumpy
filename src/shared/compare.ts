import { evaluate } from "../gate/evaluate.ts";
import { KINDS, type Kind, type Operation } from "../gate/operations.ts";
import type { Decision, Facts, Outcome, Policy, Rule } from "../gate/policy.ts";
import { kindsIn } from "../gate/sentences.ts";

/** What someone can try the rules on, as fields in a form. */
export type Example = {
	kind: Kind;
	path?: string;
	container?: string;
	/** As in a rule: database/schema.table. */
	table?: string;
	rows?: number;
	/** In UTC. Now, when it is left out. */
	hour?: number;
};

/** An operation of this kind on this target. Only what rules look at is real in it. */
export function exampleOperation({ kind, path, container, table }: Example): Operation {
	const [database = "", rest = ""] = (table ?? "shop/public.orders").split("/");
	const [schema = "", name = ""] = rest.split(".");
	const where = [{ column: "id", is: "=" as const, value: 1 }];
	const at = { path: path ?? "/srv/example" };
	const one = { container: container ?? "example" };
	switch (kind) {
		case "host.info":
		case "host.processes":
		case "container.list":
			return { kind };
		case "file.list":
		case "file.delete":
			return { kind, ...at };
		case "file.read":
			return { kind, ...at, offset: 0, length: 1 };
		case "file.write":
			return { kind, ...at, content: "" };
		case "file.edit":
			return { kind, ...at, find: "a", replace: "b" };
		case "container.logs":
			return { kind, ...one, lines: 1 };
		case "container.inspect":
		case "container.start":
		case "container.stop":
		case "container.restart":
			return { kind, ...one };
		case "database.schema":
			return { kind, database };
		case "database.read":
			return { kind, database, sql: "SELECT 1" };
		case "database.update":
			return { kind, database, table: { schema, name }, where, set: { id: 1 } };
		case "database.delete":
			return { kind, database, table: { schema, name }, where };
		case "database.insert":
			return { kind, database, table: { schema, name }, rows: [{ id: 1 }] };
		case "undo":
			return { kind, operationId: "example" };
	}
}

export const touchesRows = (kind: Kind) => kind.startsWith("database.") && KINDS[kind].changes;

export const exampleFacts = ({ kind, rows, hour }: Example, now = Date.now()): Facts => ({
	now: hour === undefined ? now : hour * 60 * 60 * 1000,
	rows: touchesRows(kind) ? (rows ?? 1) : null,
});

const STRICTNESS: Record<Outcome, number> = { run: 0, approve: 1, never: 2 };
const rank = ({ outcome, critical }: Decision) => STRICTNESS[outcome] + (critical ? 0.5 : 0);

/** Something that a pattern covers: its stars become plain names. */
const something = (pattern: string) =>
	pattern.replaceAll("**", "example").replaceAll("*", "example");

const unique = <T>(values: T[]) => [...new Set(values)];

/** Examples of what a rule decides, also at the places that the rules of `other` draw a line at. */
function examplesOf(rule: Rule, other: Policy): Example[] {
	const from = [rule, ...other.rules];
	const some = (list: "paths" | "tables" | "containers", otherwise: string) =>
		unique([...from.flatMap((each) => each[list] ?? []).map(something), otherwise]).slice(0, 60);
	const paths = some("paths", "/srv/example");
	const tables = some("tables", "shop/public.orders");
	const containers = some("containers", "example");
	const rows = unique(
		from.flatMap(({ maxRows }) => (maxRows === undefined ? [] : [maxRows, maxRows + 1])).concat(1),
	).filter((count) => count > 0);
	const hours = unique(
		from.flatMap((each) => (each.hours ? [each.hours.from, each.hours.to] : [])),
	);
	const times = hours.length > 0 ? hours : [undefined];
	const examples = kindsIn(rule).flatMap((kind): Example[] => {
		if (kind.startsWith("file.")) return paths.map((path) => ({ kind, path }));
		if (kind.startsWith("container.")) return containers.map((container) => ({ kind, container }));
		if (touchesRows(kind))
			return tables.flatMap((table) => rows.map((n) => ({ kind, table, rows: n })));
		if (kind.startsWith("database.")) return tables.map((table) => ({ kind, table }));
		return [{ kind }];
	});
	return examples.flatMap((example) => times.map((hour) => ({ ...example, hour })));
}

/**
 * Whether a server's own file is stricter than a rule from the app, which then doesn't get its way.
 * Tried on examples, so it can miss a line that is drawn in an unusual place. It only informs: the server
 * decides for itself.
 */
export function stricterOnServer(
	rule: Rule,
	serverPolicy: Policy,
): { outcome: Outcome; everywhere: boolean } | null {
	const alone: Policy = { version: 1, rules: [rule] };
	let decided = 0;
	const stricter: Outcome[] = [];
	for (const example of examplesOf(rule, serverPolicy)) {
		const operation = exampleOperation(example);
		const facts = exampleFacts(example, 0);
		const app = evaluate(alone, operation, facts);
		if (app.ruleId !== rule.id) continue;
		decided++;
		const server = evaluate(serverPolicy, operation, facts);
		if (rank(server) > rank(app)) stricter.push(server.outcome);
	}
	if (stricter.length === 0) return null;
	return {
		// The mildest it always is: "it waits there" is still true when some of it never runs.
		outcome: stricter.includes("approve") ? "approve" : "never",
		everywhere: stricter.length === decided,
	};
}
