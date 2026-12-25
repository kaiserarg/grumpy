// Limits on use, and how much is left of them.
import { z } from "zod";
import { Mode } from "./llm.ts";

export const Unit = z.enum(["dollars", "tokens", "requests"]);
export type Unit = z.infer<typeof Unit>;

export const Span = z.enum(["minute", "5h", "day", "week", "month"]);
export type Span = z.infer<typeof Span>;
export const spanNames: Record<Span, string> = {
	minute: "minute",
	"5h": "5 hours",
	day: "day",
	week: "week",
	month: "month",
};

/** What a quota applies to. `source` is a program with its own plan, whose use is read from its logs. */
export const Scope = z.discriminatedUnion("type", [
	z.object({ type: z.literal("all") }),
	z.object({
		type: z.enum(["provider", "model", "project", "app"]),
		id: z.string().min(1, "Say which one."),
	}),
	z.object({ type: z.literal("source"), id: z.enum(["claude-code", "codex"]) }),
]);
export type Scope = z.infer<typeof Scope>;

export const NewQuota = z.object({
	label: z.string().trim().max(80).default(""),
	scope: Scope,
	unit: Unit,
	amount: z.number().positive("Give an amount above zero.").finite(),
	span: Span,
	/** Any moment at which it resets, past or future. Without one, days, weeks and months follow the calendar. */
	resetsAt: z.iso.datetime({ offset: true }).nullable().default(null),
	/** Hard: requests stop. Soft: it only warns. */
	hard: z.boolean().default(true),
	enabled: z.boolean().default(true),
});
export type NewQuota = z.input<typeof NewQuota>;

export const QuotaChange = z.object({
	label: z.string().trim().max(80).optional(),
	scope: Scope.optional(),
	unit: Unit.optional(),
	amount: z.number().positive("Give an amount above zero.").finite().optional(),
	span: Span.optional(),
	resetsAt: z.iso.datetime({ offset: true }).nullable().optional(),
	hard: z.boolean().optional(),
	enabled: z.boolean().optional(),
});

export type Forecast =
	/** Not enough to tell yet. */
	| { known: false }
	| {
			known: true;
			/** Units an hour, recent use counting more. */
			perHour: number;
			/** Where it will stand at the reset. For a rolling window: the highest it gets within one span. */
			expected: number;
			/** When it runs out, if that comes before the reset. */
			runsOutAt: string | null;
	  };

export type Quota = {
	id: string;
	/** The name a person gave it, or else what it is: "$20 a month". */
	label: string;
	named: boolean;
	scope: Scope;
	/** The scope in words: "Anthropic", "Claude Code", "everything". */
	about: string;
	unit: Unit;
	amount: number;
	span: Span;
	hard: boolean;
	enabled: boolean;
	/** A provider's response headers told us. Nobody set it up, and it can only be turned off. */
	reported: boolean;
	resetsAt: string | null;
};

export type QuotaState = Quota & {
	used: number;
	/** Held for requests that are running now. */
	held: number;
	left: number;
	/** Null when the window rolls, so there is no one moment when it is all back. */
	window: { start: string; end: string | null };
	forecast: Forecast;
	/** 0 plenty left, 1 used up. */
	pressure: number;
	/** A lot left that is lost at a reset that is near. */
	spare: boolean;
	/** One sentence on how it stands. */
	words: string;
};

export type QuotaList = { quotas: QuotaState[]; mode: Mode; timeZone: string };

/** For whom a mode is set. Without `for`, the hub. `mode: null` goes back to the hub's. */
export const ModeChange = z
	.object({
		mode: Mode.nullable(),
		for: z.object({ type: z.enum(["project", "app"]), id: z.string() }).optional(),
	})
	.refine((change) => change.mode !== null || change.for, "The hub always has a mode.");

export const Plan = z.enum(["claude", "chatgpt", "api"]);
export type Plan = z.infer<typeof Plan>;
export type Suggestion = Omit<z.output<typeof NewQuota>, "amount"> & {
	/** Never a plan's published limit: those change and aren't stated reliably. The person fills it in. */
	amount: null;
	/** The most that was used in one such window so far, as a hint. Null when nothing was seen. */
	most: number | null;
	why: string;
};

/** $4.20, 1,200 tokens, 1 request */
export function amountOf(unit: Unit, n: number): string {
	if (unit === "dollars") {
		const digits = Number.isInteger(n) ? 0 : 2;
		const text = n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
		return n > 0 && n < 0.01 ? "less than $0.01" : `$${text}`;
	}
	const whole = Math.round(n);
	return `${whole.toLocaleString("en-US")} ${whole === 1 ? unit.slice(0, -1) : unit}`;
}
