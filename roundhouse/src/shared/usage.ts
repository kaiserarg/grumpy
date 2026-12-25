import { z } from "zod";
import type { Decision, Mode } from "./llm.ts";
import type { QuotaState } from "./quota.ts";

export const Range = z.enum(["day", "week", "month", "year"]);
export type Range = z.infer<typeof Range>;
export const By = z.enum(["model", "provider", "project", "kind", "who"]);
export type By = z.infer<typeof By>;
/** `covered` is what use of a plan would have cost at the prices of the API. It was never charged. */
export const Measure = z.enum(["paid", "covered", "tokens", "requests"]);
export type Measure = z.infer<typeof Measure>;

export type UsageOverTime = {
	/** When each column starts, and one more: the end of the last. */
	edges: string[];
	/** The biggest first; the rest together as "Everything else", with key null. One value for each column. */
	groups: { key: string | null; name: string; values: number[]; total: number }[];
	total: number;
};
export type Totals = {
	paid: number;
	covered: number;
	/** Fresh ones in, out, and read from a cache. */
	input: number;
	output: number;
	cached: number;
	requests: number;
	failed: number;
	/** Requests whose price isn't known. What they cost is missing from the dollars. */
	unpriced: number;
};

/** What one model, project or kind of work used in the whole time. None are put together here. */
export type Spent = Pick<Totals, "paid" | "covered" | "requests" | "unpriced"> & {
	key: string;
	name: string;
	tokens: number;
};
export type UsageAnswer = UsageOverTime & {
	totals: Totals;
	/** The same for a time as long, right before. Null when the hub wasn't there for all of it. */
	before: Totals | null;
	spent: Spent[];
};

/** The foot of the navigation: what the mode is doing, and the limit that is closest. */
export type Now = {
	mode: Mode;
	line: string;
	tightest: Pick<
		QuotaState,
		"id" | "label" | "about" | "amount" | "used" | "held" | "forecast" | "words"
	> | null;
};

export const Filter = z.object({
	source: z.enum(["hub", "claude-code", "codex"]).optional(),
	model: z.string().optional(),
	provider: z.string().optional(),
	project: z.string().optional(),
	status: z.enum(["ok", "error", "stopped"]).optional(),
});
export type Filter = z.infer<typeof Filter>;

export type Request = {
	id: number;
	at: string;
	source: "hub" | "claude-code" | "codex";
	model: string;
	/** Null when the model was removed since. */
	modelName: string | null;
	who: string;
	kind: string | null;
	input: number;
	output: number;
	cached: number;
	cost: number;
	paid: boolean;
	/** A price wasn't known then, so `cost` is too low. */
	unpriced: boolean;
	firstMs: number | null;
	totalMs: number | null;
	status: "ok" | "error" | "stopped";
	error: string | null;
};
export type Requests = {
	rows: Request[] /** Pass as `before` for the ones earlier than these. */;
	next: string | null;
};
/** A request with how it was routed. Null for one read from another program's log. */
export type RequestDetail = Request & { decision: Decision | null; names: Record<string, string> };
