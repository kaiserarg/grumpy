import type { Context } from "hono";
import { FREE, type LimitName, PAID_PLANS, PLANS, type PlanId, planById } from "../shared/plans";
import { record } from "./activity";
import { type AppEnv, fail, type Settings } from "./http";
import {
	isConfigured,
	type StripeCheckout,
	StripeError,
	type StripeSubscription,
	stripe,
} from "./stripe";

/** In these states a subscription is over for good. In any other, Stripe may still charge for it. */
const OVER = ["canceled", "incomplete_expired"];
export const isOver = (status: string) => OVER.includes(status);

export type Subscription = {
	id: string;
	plan: string;
	interval: "month" | "year";
	status: string;
	renews_at: number | null;
	ends_at: number | null;
	payment_problem: number;
};

const PLAN = "SELECT plan FROM workspace_plans WHERE workspace_id = ?";

/** The plan a workspace has now. */
export async function planOf(db: D1Database, workspaceId: string) {
	return planById(await db.prepare(PLAN).bind(workspaceId).first<string>("plan"));
}

/**
 * How many of something the workspace's plan allows. Outside `inWorkspace`, pass the workspace's id.
 * To hold under load, compare in the same statement that adds:
 * `INSERT ... SELECT ... WHERE (SELECT count(*) ...) < ?`.
 */
export async function limit(
	c: Context<AppEnv>,
	name: LimitName,
	workspaceId: string = c.var.workspaceId,
): Promise<number> {
	return (await planOf(c.env.DB, workspaceId)).limits[name];
}

/** SQL for how many of something a workspace's plan allows. `id` is SQL for its id. */
const allowed = (id: string, name: LimitName) =>
	`(CASE (SELECT plan FROM workspace_plans AS p WHERE p.workspace_id = ${id})
	${PAID_PLANS.map((plan) => `WHEN '${plan.id}' THEN ${plan.limits[name]}`).join(" ")}
	ELSE ${FREE.limits[name]} END)`;

/** SQL that is true while a workspace has fewer of something than its plan allows. `id` is SQL for its id. */
export const hasRoom = (id: string, name: LimitName = "members") =>
	`(SELECT count(*) FROM ${name} AS m WHERE m.workspace_id = ${id}) < ${allowed(id, name)}`;

/**
 * The servers that agents may ask, which is all of them unless the plan went down: then the ones added
 * first. The others stay in the list. Undo works on every server, whatever the plan.
 */
export async function serversInPlan(db: D1Database, workspaceId: string) {
	const { results } = await db
		.prepare(
			`SELECT id FROM servers WHERE workspace_id = ?1 ORDER BY created_at, id LIMIT ${allowed("?1", "servers")}`,
		)
		.bind(workspaceId)
		.all<{ id: string }>();
	return new Set(results.map(({ id }) => id));
}

/** The subscription Stripe may still charge for, if there is one. */
export const openSubscription = (db: D1Database, workspaceId: string) =>
	db
		.prepare(
			`SELECT * FROM subscriptions WHERE workspace_id = ? AND status NOT IN (${OVER.map(() => "?")})
			 ORDER BY status IN ('active', 'trialing', 'past_due') DESC, asked_at DESC LIMIT 1`,
		)
		.bind(workspaceId, ...OVER)
		.first<Subscription>();

export const isGone = (error: unknown) =>
	error instanceof StripeError && error.code === "resource_missing";

/**
 * Asks Stripe for the subscription and stores the answer. Events can arrive late, twice or out of
 * order, so what they say is never stored: they only tell us to ask.
 *
 * With an `eventId`, `first` says whether this is the first time that event was handled.
 */
export async function syncSubscription(env: Env & Settings, id: string, eventId?: string) {
	const askedAt = Date.now();
	const db = env.DB;
	const subscription = await stripe<StripeSubscription>(env, "GET", `subscriptions/${id}`).catch(
		(error) => {
			if (isGone(error)) return null;
			throw error;
		},
	);
	if (!subscription) {
		// It is stored but gone at Stripe, so nothing is paid for it any more.
		await db
			.prepare("UPDATE subscriptions SET status = 'canceled', asked_at = ? WHERE id = ?")
			.bind(askedAt, id)
			.run();
	}
	const owner = subscription
		? await db
				.prepare("SELECT workspace_id FROM billing_customers WHERE customer_id = ?")
				.bind(subscription.customer)
				.first<string>("workspace_id")
		: null;
	const seen = db
		.prepare("INSERT INTO stripe_events (id, handled_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
		.bind(eventId ?? null, askedAt);
	// No owner: the workspace was deleted, or the subscription isn't this app's.
	if (!subscription || !owner) {
		if (eventId) await seen.run();
		return null;
	}

	const item = subscription.items.data[0];
	const plan = item?.price.metadata.plan ?? "";
	if (!PLANS.some((p) => p.id === plan)) {
		console.error(JSON.stringify({ message: "Subscription has an unknown plan", id, plan }));
	}
	const renews = item ? item.current_period_end * 1000 : null;
	const ends = subscription.cancel_at
		? subscription.cancel_at * 1000
		: subscription.cancel_at_period_end
			? renews
			: null;
	const problem =
		["past_due", "unpaid", "incomplete"].includes(subscription.status) ||
		subscription.collection_details?.requires_attention;
	const save = db
		.prepare(
			`INSERT INTO subscriptions
			 (id, workspace_id, plan, interval, status, renews_at, ends_at, payment_problem, asked_at)
			 SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM workspaces WHERE id = ?
			 ON CONFLICT (id) DO UPDATE SET plan = excluded.plan, interval = excluded.interval,
			 status = excluded.status, renews_at = excluded.renews_at, ends_at = excluded.ends_at,
			 payment_problem = excluded.payment_problem, asked_at = excluded.asked_at
			 WHERE excluded.asked_at >= subscriptions.asked_at`,
		)
		.bind(
			id,
			plan,
			item?.price.recurring?.interval ?? "month",
			subscription.status,
			renews,
			ends,
			problem ? 1 : 0,
			askedAt,
			owner,
		);
	// One transaction, so that of two calls at once only one sees the plan change.
	const readPlan = db.prepare(PLAN).bind(owner);
	const results = await db.batch<{ plan: string }>([
		readPlan,
		save,
		readPlan,
		...(eventId ? [seen] : []),
	]);
	const before = planById(results[0]?.results[0]?.plan);
	const after = planById(results[2]?.results[0]?.plan);
	return {
		workspaceId: owner,
		first: eventId ? results[3]?.meta.changes === 1 : true,
		changedTo: before.id === after.id ? null : (after.id as PlanId),
	};
}

/**
 * For the daily job. Asks Stripe about subscriptions that should have renewed or ended an hour ago,
 * but of which no webhook told us. In any order, so that ones which keep failing can't block the rest.
 */
export async function refreshOverdue(env: Env & Settings) {
	if (!isConfigured(env)) return;
	const { results } = await env.DB.prepare(
		`SELECT id FROM subscriptions WHERE min(renews_at, coalesce(ends_at, renews_at)) < ?
		 AND status NOT IN (${OVER.map(() => "?")}) ORDER BY random() LIMIT 10`,
	)
		.bind(Date.now() - 60 * 60 * 1000, ...OVER)
		.all<{ id: string }>();
	for (const { id } of results) {
		try {
			const result = await syncSubscription(env, id);
			if (!result?.changedTo) continue;
			const plan = planById(result.changedTo).name;
			const where = { workspaceId: result.workspaceId, userId: null };
			await record({ env, var: {} }, "billing.plan", { plan }, where);
		} catch (error) {
			console.error(
				JSON.stringify({ message: "Subscription not refreshed", id, error: `${error}` }),
			);
		}
	}
}

/**
 * Sends invoices for the workspaces a person owns to `to`, after their address or the owner changed.
 * An address that someone chose at Stripe stays: only `from`, the one we gave it, is replaced.
 */
export async function moveInvoices(env: Env & Settings, ownerId: string, from: string, to: string) {
	if (!isConfigured(env)) return;
	const { results } = await env.DB.prepare(
		`SELECT customer_id AS id FROM billing_customers JOIN members USING (workspace_id)
		 WHERE user_id = ? AND role = 'owner'`,
	)
		.bind(ownerId)
		.all<{ id: string }>();
	for (const { id } of results) {
		const { email } = await stripe<{ email: string | null }>(env, "GET", `customers/${id}`);
		if (email === from) await stripe(env, "POST", `customers/${id}`, { email: to });
	}
}

/**
 * Closes the Checkout page a workspace opened before, so it can't be paid any more.
 * If it was already paid, stores the subscription.
 */
export async function closeCheckout(env: Env & Settings, checkoutId: string) {
	let checkout: StripeCheckout;
	try {
		const path = `checkout/sessions/${checkoutId}`;
		checkout = await stripe<StripeCheckout>(env, "GET", path);
		if (checkout.status === "open") {
			// It can be paid between these two calls. Then this fails, and the look after it shows why.
			checkout = await stripe<StripeCheckout>(env, "POST", `${path}/expire`).catch(() =>
				stripe<StripeCheckout>(env, "GET", path),
			);
		}
	} catch (error) {
		if (isGone(error)) return;
		throw error;
	}
	if (checkout.status === "open") {
		return fail(409, "An earlier checkout is still open. Try again in a minute.");
	}
	if (checkout.subscription) await syncSubscription(env, checkout.subscription);
}

/**
 * For a workspace whose customer isn't at Stripe any more: someone deleted it there, or the key is now
 * another account's or a live one. Stops believing in what was paid there, so the owner can start again.
 */
export async function forgetCustomer(env: Env & Settings, workspaceId: string) {
	const { results } = await env.DB.prepare("SELECT id FROM subscriptions WHERE workspace_id = ?")
		.bind(workspaceId)
		.all<{ id: string }>();
	for (const { id } of results) await syncSubscription(env, id);
	await env.DB.prepare("DELETE FROM billing_customers WHERE workspace_id = ?")
		.bind(workspaceId)
		.run();
}

/**
 * Stops everything Stripe would still charge a workspace for, at once. Call this before deleting the
 * workspace. It throws when Stripe can't be reached, and then the workspace must not be deleted.
 */
export async function cancelBilling(c: Context<AppEnv>, workspaceId: string) {
	const { env } = c;
	const customer = await env.DB.prepare(
		"SELECT checkout_id FROM billing_customers WHERE workspace_id = ?",
	)
		.bind(workspaceId)
		.first<{ checkout_id: string | null }>();
	if (!customer) return;
	if (!isConfigured(env)) {
		if (await openSubscription(env.DB, workspaceId)) {
			return fail(409, "This workspace has a subscription, but billing isn't set up. Contact us.");
		}
		return;
	}
	if (customer.checkout_id) await closeCheckout(env, customer.checkout_id);
	const { results } = await env.DB.prepare(
		`SELECT id FROM subscriptions WHERE workspace_id = ? AND status NOT IN (${OVER.map(() => "?")})`,
	)
		.bind(workspaceId, ...OVER)
		.all<{ id: string }>();
	for (const { id } of results) {
		await stripe(env, "DELETE", `subscriptions/${id}`).catch((error) => {
			if (!isGone(error)) throw error;
		});
		await syncSubscription(env, id);
	}
}
