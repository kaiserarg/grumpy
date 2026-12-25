import { KINDS, type Kind } from "../../../../gate/operations";
import type { Outcome, Rule } from "../../../../gate/policy";
import { kindsIn, kindsOf, SUBJECTS, type Subject } from "../../../../gate/sentences";

export type About = Subject | "all";

/** A rule as the form has it: about one subject, with one list of places. */
export type Draft = {
	outcome: Outcome;
	critical: boolean;
	about: About;
	kinds: Kind[];
	/** One on each line. */
	places: string;
	maxRows: string;
	hours: { from: number; to: number } | null;
};

export const ABOUT: Record<About, string> = {
	file: "Files",
	database: "Databases",
	container: "Containers",
	host: "The server itself",
	all: "Everything",
};
/** What a subject's places are called, and how to write one. */
export const PLACES: Partial<
	Record<About, { limit: "paths" | "tables" | "containers"; label: string; hint: string }>
> = {
	file: {
		limit: "paths",
		label: "Only in these folders or files",
		hint: "One on each line. /srv/app/** is the folder and all in it, /srv/app/*.log the logs right in it.",
	},
	database: {
		limit: "tables",
		label: "Only in these tables",
		hint: "One on each line, as database/schema.table, such as shop/public.orders. * stands for any name.",
	},
	container: {
		limit: "containers",
		label: "Only these containers",
		hint: "One name on each line. web-* is every name that starts with web-.",
	},
};

const ROW_CHANGES: Kind[] = ["database.update", "database.delete", "database.insert"];
export const canLimitRows = ({ kinds, outcome }: Pick<Draft, "kinds" | "outcome">) =>
	outcome !== "never" && kinds.length > 0 && kinds.every((kind) => ROW_CHANGES.includes(kind));

/** What is ticked at first: the changes, since those are what most rules are about. */
export function firstKinds(about: About): Kind[] {
	if (about === "all") return [];
	const kinds = kindsOf(about);
	const changes = kinds.filter((kind) => KINDS[kind].changes);
	return changes.length > 0 ? changes : kinds;
}

export const newDraft = (): Draft => ({
	outcome: "never",
	critical: false,
	about: "file",
	kinds: firstKinds("file"),
	places: "",
	maxRows: "",
	hours: null,
});

const subjectOf = (kinds: Kind[]) =>
	SUBJECTS.find((subject) => kinds.every((kind) => kind.startsWith(`${subject}.`)));

/** The form for a rule that is there, or null when it says more than the form can. */
export function draftOf(rule: Rule): Draft | null {
	const named = kindsIn(rule);
	const about = rule.kinds.length === 0 ? "all" : subjectOf(named);
	const kinds = about && about !== "all" ? named.filter((k) => kindsOf(about).includes(k)) : named;
	if (!about || kinds.length === 0) return null;
	const limit = PLACES[about]?.limit;
	const others = (["paths", "tables", "containers"] as const).filter((name) => name !== limit);
	if (others.some((name) => rule[name])) return null;
	return {
		outcome: rule.outcome,
		critical: rule.critical,
		about,
		kinds: about === "all" ? [] : kinds,
		places: (limit && rule[limit]?.join("\n")) ?? "",
		maxRows: rule.maxRows === undefined ? "" : String(rule.maxRows),
		hours: rule.hours ?? null,
	};
}

export function ruleOf(draft: Draft, id: string): Rule {
	const { about, outcome } = draft;
	const limit = PLACES[about]?.limit;
	const places = draft.places
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const all = about !== "all" && kindsOf(about).every((kind) => draft.kinds.includes(kind));
	return {
		id,
		outcome,
		// A rule that restricts also holds for what is added to its subject later. One that loosens doesn't.
		kinds: about === "all" ? [] : all && outcome !== "run" ? [`${about}.*`] : draft.kinds,
		...(limit && places.length > 0 ? { [limit]: places } : {}),
		...(canLimitRows(draft) && draft.maxRows !== "" ? { maxRows: Number(draft.maxRows) } : {}),
		...(draft.hours ? { hours: draft.hours } : {}),
		critical: outcome === "approve" && draft.critical,
	};
}

/** Whether a rule lets changes run anywhere, any time, without a limit. */
export const isWide = (rule: Rule) =>
	rule.outcome === "run" &&
	!rule.paths &&
	!rule.tables &&
	!rule.containers &&
	rule.maxRows === undefined &&
	kindsIn(rule).some((kind) => KINDS[kind].changes);

/** The name of a new rule. The server's log and the agents see it. */
export const newRuleId = () => `app-${crypto.randomUUID().slice(0, 6)}`;
