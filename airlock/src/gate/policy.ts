import { z } from "zod";
import { KINDS, type Kind, type Operation } from "./operations.ts";

/** run: goes ahead, after a restore point if it changes anything. approve: waits for a person. */
export const OUTCOMES = ["run", "approve", "never"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/**
 * Strict: a misspelled limit, such as "path" for "paths", must be an error. Left out, the rule would
 * hold for everything.
 */
export const ruleSchema = z.strictObject({
	id: z.string().min(1).max(64),
	outcome: z.enum(OUTCOMES),
	/** Which operations: exact kinds, or a family such as "file.*". Empty means all. */
	kinds: z.array(z.string().max(40)).max(40).default([]),
	/** Only these paths: `*` within one folder name, `**` across folders. */
	paths: z.array(z.string().max(1024)).max(100).optional(),
	/** Only these tables, as "database/schema.table", where each part can be `*`. */
	tables: z.array(z.string().max(200)).max(100).optional(),
	containers: z.array(z.string().max(128)).max(100).optional(),
	/**
	 * Matches changes of up to this many rows. In a rule that lets them run, this is for an hour and each
	 * table: what ran there without asking counts, or an agent could empty a table a few rows at a time.
	 */
	maxRows: z.number().int().min(0).max(1000).optional(),
	/** Matches from one hour of the day to another, in UTC. 22 to 6 goes past midnight. */
	hours: z
		.strictObject({ from: z.number().int().min(0).max(23), to: z.number().int().min(0).max(23) })
		.optional(),
	/** An `approve` that a phone isn't enough for: it takes a command on the server itself. */
	critical: z.boolean().default(false),
});
export type Rule = z.output<typeof ruleSchema>;

export const policySchema = z.strictObject({
	version: z.literal(1),
	rules: z.array(ruleSchema).max(200),
});
export type Policy = z.output<typeof policySchema>;

/** Rows a change may touch. No rule and no approval goes past this. */
export const MAX_ROWS = 1000;

export type Decision = {
	outcome: Outcome;
	critical: boolean;
	/** One sentence for the agent and the person. */
	reason: string;
	/** The rule that decided, or null for the default. */
	ruleId: string | null;
};

/** What is known when deciding. `rows` only after counting, so a change is decided again then. */
export type Facts = {
	now: number;
	rows: number | null;
	/** Rows of the same table that rules let change without asking, in the last UNASKED_TIME. */
	rowsLately?: number;
};
export const UNASKED_TIME = 60 * 60 * 1000;

/** Where the policy file is, and other places nobody can touch whatever the rules say. */
export const PROTECTED_PATHS = [
	"/etc/airlock/**",
	"/var/lib/airlock/**",
	"/opt/airlock/**",
	"/run/airlock/**",
	"/etc/sudoers*",
	"/etc/sudoers.d/**",
	"/etc/shadow*",
	"/etc/gshadow*",
	"/etc/passwd*",
	"/etc/group*",
	"/etc/ssh/**",
	"/**/.ssh/**",
	"/etc/cron*",
	"/etc/cron*/**",
	"/var/spool/cron/**",
	"/etc/systemd/**",
	"/lib/systemd/**",
	"/usr/lib/systemd/**",
	"/run/systemd/**",
	"/usr/local/lib/systemd/**",
	"/**/.config/systemd/**",
	"/etc/init.d/**",
	"/etc/profile*",
	"/etc/profile.d/**",
	"/etc/docker/**",
	"/var/lib/docker/**",
	"/var/lib/containerd/**",
	"/etc/ld.so*",
	"/etc/ld.so*/**",
	"/etc/pam.d/**",
	"/proc/**",
	"/sys/**",
	"/dev/**",
	"/boot/**",
];

const STRICTNESS: Record<Outcome, number> = { run: 0, approve: 1, never: 2 };

/** The stricter of two decisions. The server's file and the service's rules are joined with this. */
export function stricter(a: Decision, b: Decision): Decision {
	const first = STRICTNESS[a.outcome] >= STRICTNESS[b.outcome] ? a : b;
	return { ...first, critical: first.outcome === "approve" && (a.critical || b.critical) };
}

export const isKnownKind = (kind: string): kind is Kind => Object.hasOwn(KINDS, kind);

/** Implemented in evaluate.ts. Pure: the same input gives the same answer on the service and the server. */
export type Evaluate = (policy: Policy, operation: Operation, facts: Facts) => Decision;
