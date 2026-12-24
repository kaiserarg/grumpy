import { z } from "zod";

/**
 * Every plan the app sells. All other code, and Stripe's own products and prices, follow from this list.
 *
 * PLACEHOLDER descriptions, prices and limits: decide the real ones before selling anything.
 * Prices are in cents. A plan's id is stored with its subscriptions, so don't change it once in use.
 * For a new limit, add it to every plan and check it in the API with `limit(c, "NAME")`.
 */
export const PLANS = [
	{
		id: "free",
		name: "Free",
		description: "To try it out",
		monthly: 0,
		yearly: 0,
		limits: { members: 10 },
	},
	{
		id: "pro",
		name: "Pro",
		description: "For small teams",
		monthly: 1900,
		yearly: 19000,
		limits: { members: 50 },
	},
	{
		id: "team",
		name: "Team",
		description: "For larger teams",
		monthly: 4900,
		yearly: 49000,
		limits: { members: 200 },
	},
] as const satisfies {
	id: string;
	name: string;
	description: string;
	monthly: number;
	yearly: number;
	limits: Record<string, number>;
}[];

export const CURRENCY = "usd";

export type Plan = (typeof PLANS)[number];
export type PlanId = Plan["id"];
export type LimitName = keyof Plan["limits"];
export type Interval = "month" | "year";

export const FREE: Plan = PLANS[0];
export const PAID_PLANS = PLANS.filter((plan) => plan.monthly > 0);
/** The plan with this id. An id that is no longer sold counts as free. */
export const planById = (id: string | null | undefined): Plan =>
	PLANS.find((plan) => plan.id === id) ?? FREE;

export const priceOf = (plan: Plan, interval: Interval) =>
	interval === "year" ? plan.yearly : plan.monthly;

/** "$19", or "$19.50" when there are cents. */
export const formatPrice = (cents: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: CURRENCY,
		minimumFractionDigits: cents % 100 ? 2 : 0,
	}).format(cents / 100);

/** How each limit reads in a list of what a plan includes. */
export const LIMIT_LABELS: Record<LimitName, (count: number) => string> = {
	members: (count) => `Up to ${count} members`,
};

export const checkoutInput = z.object({
	plan: z.enum(PLANS.map((plan) => plan.id)).refine((id) => id !== FREE.id, "Pick a paid plan"),
	interval: z.enum(["month", "year"]),
});

export type Billing = {
	/** False until the Stripe keys are set. */
	configured: boolean;
	plan: PlanId;
	interval: Interval | null;
	/** Stripe's word for the subscription's state, or null on the free plan. */
	status: string | null;
	renewsAt: number | null;
	/** Set when the subscription is cancelled but still runs until then. */
	endsAt: number | null;
	paymentProblem: boolean;
	/** Whether there is a Stripe subscription to manage. */
	subscribed: boolean;
	/** Whether Stripe has invoices or a card for this workspace. */
	hasCustomer: boolean;
	usage: Record<LimitName, number>;
};
