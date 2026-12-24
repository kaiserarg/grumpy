/**
 * Every plan the app sells. All other code, and Stripe's own products and prices, follow from this list.
 *
 * The prices are first guesses and nobody has paid them yet: test mode only.
 * Prices are in cents. A plan's id is stored with its subscriptions, so don't change it once in use.
 * For a new limit, add it to every plan and check it in the API with `limit(c, "NAME")`.
 * What keeps people safe, such as approvals, restore points and undo, is never a reason to pay.
 */
export const PLANS = [
	{
		id: "free",
		name: "Free",
		description: "For one server of your own",
		monthly: 0,
		yearly: 0,
		foundingYear: false,
		limits: { servers: 1, members: 10 },
		historyDays: 7,
		report: false,
	},
	{
		id: "solo",
		name: "Solo",
		description: "For a developer with a few servers",
		monthly: 2900,
		yearly: 29000,
		foundingYear: false,
		limits: { servers: 3, members: 20 },
		historyDays: 90,
		report: false,
	},
	{
		id: "agency",
		name: "Agency",
		description: "For running your clients' servers",
		monthly: 7900,
		yearly: 24900,
		foundingYear: true,
		limits: { servers: 10, members: 50 },
		historyDays: 365,
		report: true,
	},
] as const satisfies {
	id: string;
	name: string;
	description: string;
	monthly: number;
	yearly: number;
	/** The yearly price is a low one for the first customers, and is labeled so. */
	foundingYear: boolean;
	limits: Record<string, number>;
	/** How far back history can be seen. Never delete by it: someone who upgrades again gets the rest back. */
	historyDays: number;
	/** The monthly report to print for a client. */
	report: boolean;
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

/** How many days back a workspace on this plan sees its history. */
export const historyDays = (plan: PlanId) => planById(plan).historyDays;

/** "$19", or "$19.50" when there are cents. */
export const formatPrice = (cents: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: CURRENCY,
		minimumFractionDigits: cents % 100 ? 2 : 0,
	}).format(cents / 100);

/** What a plan includes, as a list to read. */
export const includes = ({ limits, historyDays, report }: Plan) => [
	limits.servers === 1 ? "1 server" : `${limits.servers} servers`,
	`${limits.members} members`,
	historyDays === 365 ? "1 year of history" : `${historyDays} days of history`,
	...(report ? ["Monthly report for each client"] : []),
];

/** The limits, in the order they are shown, with what being over one means. */
export const LIMITS: Record<LimitName, { label: string; over: string }> = {
	servers: {
		label: "Servers",
		over: "Agents can only use the ones you added first. The others stay in your list, and can still be undone on.",
	},
	members: { label: "Members", over: "Everyone stays, but nobody new can join." },
};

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
