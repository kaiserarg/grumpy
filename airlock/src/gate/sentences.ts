import { KINDS, type Kind } from "./operations.ts";
import { isKnownKind, type Outcome, type Rule } from "./policy.ts";

/** What a rule can be about. One rule is about one of these, or about everything. */
export const SUBJECTS = ["file", "database", "container", "host"] as const;
export type Subject = (typeof SUBJECTS)[number];

const ALL_KINDS = Object.keys(KINDS) as Kind[];
/** What people choose from. Changing part of a file isn't there, because it goes with writing. */
export const kindsOf = (subject: Subject) =>
	ALL_KINDS.filter((kind) => kind.startsWith(`${subject}.`) && kind !== "file.edit");

/** The kinds a rule names, with families such as "file.*" written out. Empty means all. */
export function kindsIn(rule: Pick<Rule, "kinds">): Kind[] {
	if (rule.kinds.length === 0 || rule.kinds.includes("*")) return ALL_KINDS;
	return ALL_KINDS.filter((kind) =>
		rule.kinds.some(
			(named) => named === kind || (named.endsWith(".*") && kind.startsWith(named.slice(0, -1))),
		),
	);
}

/** Two halves of each action, around what it is done to: "changing" + "rows". */
const DOING: Record<Kind, [verb: string, thing: string]> = {
	"host.info": ["looking at", "the server"],
	"host.processes": ["listing", "processes"],
	"file.list": ["listing", "folders"],
	"file.read": ["reading", "files"],
	"file.write": ["writing", "files"],
	"file.edit": ["changing parts of", "files"],
	"file.delete": ["deleting", "files"],
	"container.list": ["listing", "containers"],
	"container.inspect": ["looking at", "containers"],
	"container.logs": ["reading", "container logs"],
	"container.start": ["starting", "containers"],
	"container.stop": ["stopping", "containers"],
	"container.restart": ["restarting", "containers"],
	"database.schema": ["looking at", "tables"],
	"database.read": ["reading", "rows"],
	"database.update": ["changing", "rows"],
	"database.delete": ["deleting", "rows"],
	"database.insert": ["adding", "rows"],
	undo: ["undoing", "changes"],
};
const FAMILY: Record<Subject, string> = {
	file: "anything with files",
	database: "anything in databases",
	container: "anything with containers",
	host: "looking at the server and its processes",
};

const list = (words: string[], last = "or") =>
	words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;

const ROW_CHANGES: Kind[] = ["database.update", "database.delete", "database.insert"];
const hasAll = (kinds: Kind[], wanted: Kind[]) => wanted.every((kind) => kinds.includes(kind));

/** "up to 50 rows an hour" for a rule that lets them run, which counts for each table. */
const upTo = ({ maxRows, outcome }: Pick<Rule, "maxRows"> & { outcome?: Outcome }) =>
	`up to ${maxRows} ${maxRows === 1 ? "row" : "rows"}${outcome === "run" ? " an hour" : " at a time"}`;

/** "writing or deleting files". */
function actions(kinds: Kind[], maxRows: string | undefined) {
	const rows = maxRows ?? "rows";
	const said: string[] = [];
	let left = kinds.includes("file.write") ? kinds.filter((kind) => kind !== "file.edit") : kinds;
	const say = (words: string, about: Kind[]) => {
		said.push(words);
		left = left.filter((kind) => !about.includes(kind));
	};
	if (maxRows === undefined) {
		for (const subject of SUBJECTS) {
			if (hasAll(left, kindsOf(subject))) say(FAMILY[subject], kindsOf(subject));
		}
	}
	if (hasAll(left, ROW_CHANGES)) say(`any change to ${rows}`, ROW_CHANGES);
	const byThing = new Map<string, string[]>();
	for (const kind of left) {
		const [verb, thing] = DOING[kind];
		const named = ROW_CHANGES.includes(kind) ? rows : thing;
		byThing.set(named, [...(byThing.get(named) ?? []), verb]);
	}
	for (const [thing, verbs] of byThing) said.push(`${list(verbs)} ${thing}`);
	return list(said);
}

const hour = (value: number) => `${String(value).padStart(2, "0")}:00`;

/** What a rule covers, without what happens: "Writing files in /srv/app/**". */
export function ruleSubject(
	rule: Omit<Rule, "id" | "outcome" | "critical"> & { outcome?: Outcome },
): string {
	const limit = rule.maxRows === undefined ? undefined : upTo(rule);
	const kinds = kindsIn(rule);
	const known = kinds.length > 0;
	const unknown = rule.kinds.filter(
		(kind) => kind !== "*" && !isKnownKind(kind) && !SUBJECTS.some((s) => kind === `${s}.*`),
	);
	const everything = kinds.length === ALL_KINDS.length;
	let what = everything ? "everything" : known ? actions(kinds, limit) : "";
	if (unknown.length > 0) what = list([what, `“${unknown.join("”, “")}”`].filter(Boolean));
	// With every kind, the limit on rows has no rows to stand beside.
	if (everything && limit) what += ` that changes ${limit}`;
	const { paths, tables, containers, hours } = rule;
	const places = [
		...(paths ?? []),
		...(tables ?? []).map((name) => (/^\*(\/\*(\.\*)?)?$/.test(name) ? "any table" : name)),
		...(containers ?? []).map((name) => (name === "*" ? "any container" : name)),
	];
	// A server's own file can have an empty list. Such a rule never applies.
	const limited = paths || tables || containers;
	const where = limited ? `in ${list(places) || "no place at all"}` : "";
	// From an hour to the same hour is the whole day.
	const when =
		hours && hours.from !== hours.to
			? ` between ${hour(hours.from)} and ${hour(hours.to)} UTC`
			: "";
	const text = `${what}${where && ` ${where}`}${when}`;
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What happens to it: the end of the sentence. */
export const outcomeWords = ({ outcome, critical }: Pick<Rule, "outcome" | "critical">) =>
	outcome === "run"
		? "runs without asking"
		: outcome === "never"
			? "is never allowed"
			: critical
				? "waits for approval on the server itself"
				: "waits for approval";

/** A rule as one plain sentence: "Any change to up to 50 rows an hour in shop/public.orders runs without asking". */
export const ruleSentence = (rule: Omit<Rule, "id">) =>
	`${ruleSubject(rule)} ${outcomeWords(rule)}`;

/**
 * What a rule also does that its sentence doesn't say. A query can reach any table through a view, so a
 * rule that keeps one table from being read holds back every query on its database.
 */
export function ruleNote(rule: Omit<Rule, "id">): string | undefined {
	if (rule.outcome === "run" || !rule.tables || !kindsIn(rule).includes("database.read")) return;
	const databases = [...new Set(rule.tables.map((table) => table.split("/")[0] ?? ""))];
	const where = databases.includes("*") ? "any database" : `the database ${list(databases)}`;
	return `A query can reach any table, so this holds for every query on ${where}.`;
}
