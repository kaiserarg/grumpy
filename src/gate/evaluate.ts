import { KINDS } from "./operations.ts";
import type { Evaluate } from "./policy.ts";

/** What holds when no rule says otherwise: looking runs, changes wait for a person. Rules are still to come. */
export const evaluate: Evaluate = (_policy, operation) =>
	KINDS[operation.kind].changes
		? { outcome: "approve", critical: false, reason: "Changes wait for a person", ruleId: null }
		: { outcome: "run", critical: false, reason: "Looking is allowed", ruleId: null };
