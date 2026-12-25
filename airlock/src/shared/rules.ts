import { z } from "zod";
import { MAX_ROWS, type Policy, policySchema, type Rule } from "../gate/policy.ts";
import { kindsIn, SUBJECTS, type Subject } from "../gate/sentences.ts";

/** What a workspace without rules of its own has: looks run, and changes wait for a person. */
export const NO_RULES: Policy = { version: 1, rules: [] };

/** Which of a rule's limits belongs to which subject. */
const LIMITS = { paths: "file", tables: "database", containers: "container" } as const;
const SUBJECT_NAMES: Record<Subject, string> = {
	file: "files",
	database: "databases",
	container: "containers",
	host: "the server",
};
/** Control, invisible and direction-changing characters: they could make a rule read as another. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;
const TABLE = /^[^/]+\/[^./]+\.[^./]+$/;
const ROW_CHANGES = ["database.update", "database.delete", "database.insert"];

const pathProblem = (path: string) =>
	!path.startsWith("/")
		? "Write each path in full, starting with /"
		: path
					.split("/")
					.some(
						(part, i, all) => part === ".." || part === "." || (!part && i > 0 && i < all.length),
					)
			? "A path can't have . or .. in it, two slashes together, or a slash at the end. For a whole folder, end it with /**"
			: undefined;

/** Why this rule can't be saved, or undefined. A rule must say exactly one thing, so it can't be misread. */
export function ruleProblem(rule: Rule): string | undefined {
	const kinds = kindsIn(rule);
	for (const named of rule.kinds) {
		const isFamily = SUBJECTS.some((subject) => named === `${subject}.*`);
		if (!isFamily && !(kinds as string[]).includes(named))
			return `There is no operation “${named}”`;
	}
	for (const [limit, subject] of Object.entries(LIMITS) as [keyof typeof LIMITS, Subject][]) {
		const values = rule[limit];
		if (!values) continue;
		if (values.length === 0) return `Name at least one of the ${limit}, or leave the limit out`;
		if (values.some((value) => !value.trim() || HIDDEN.test(value))) {
			return `One of the ${limit} is empty or has a hidden character in it`;
		}
		if (!kinds.every((kind) => kind.startsWith(`${subject}.`))) {
			return `Only a rule about ${SUBJECT_NAMES[subject]} can name ${limit}`;
		}
	}
	const badPath = rule.paths?.map(pathProblem).find(Boolean);
	if (badPath) return badPath;
	if (rule.tables?.some((table) => !TABLE.test(table))) {
		return "Write each table as database/schema.table, such as shop/public.orders";
	}
	if (rule.maxRows !== undefined) {
		if (!kinds.every((kind) => ROW_CHANGES.includes(kind))) {
			return "Only a rule about changing rows can have a limit on rows";
		}
		if (rule.maxRows < 1) return `Allow from 1 to ${MAX_ROWS} rows`;
		if (rule.outcome === "never") {
			return "A limit on rows can't forbid: it would forbid small changes and leave out big ones";
		}
	}
	if (rule.hours && rule.hours.from === rule.hours.to) return "Pick two different hours";
	if (rule.critical && rule.outcome !== "approve") {
		return "Only a rule that waits for approval can ask for it on the server";
	}
}

/** Rules as the app takes them. Those in a server's own file are the server's business. */
export const rulesSchema = policySchema.superRefine(({ rules }, context) => {
	const ids = new Set<string>();
	for (const rule of rules) {
		const message = ids.has(rule.id) ? "Two rules have the same id" : ruleProblem(rule);
		ids.add(rule.id);
		if (message) context.addIssue({ code: "custom", message });
	}
});

export const policyInput = z.object({
	policy: rulesSchema,
	/** The `updatedAt` these rules were made from. If someone saved others since, nothing is saved. */
	basedOn: z.number().int().nullable().optional(),
});

export type PolicyAnswer = {
	policy: Policy;
	/** Null when nobody has changed the rules yet. */
	updatedAt: number | null;
	updatedBy: string | null;
};
