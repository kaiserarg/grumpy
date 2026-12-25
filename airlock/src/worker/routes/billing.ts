import { type Context, Hono } from "hono";
import { checkoutInput } from "../../shared/checkout";
import { type Billing, type LimitName, type PlanId, planById } from "../../shared/plans";
import { record } from "../activity";
import {
	closeCheckout,
	forgetCustomer,
	isGone,
	openSubscription,
	planOf,
	syncSubscription,
} from "../billing";
import { type AppEnv, body, fail } from "../http";
import { ownerOnly } from "../session";
import {
	isConfigured,
	portalConfiguration,
	priceFor,
	type StripeCheckout,
	type StripeSubscription,
	stripe,
} from "../stripe";

/** Counts what each limit in plans.ts is about. */
const USAGE: Record<LimitName, string> = {
	servers: "SELECT count(*) AS count FROM servers WHERE workspace_id = ?",
	members: "SELECT count(*) AS count FROM members WHERE workspace_id = ?",
};

type Customer = { customer_id: string; checkout_id: string | null };

const customerOf = (c: Context<AppEnv>) =>
	c.env.DB.prepare("SELECT customer_id, checkout_id FROM billing_customers WHERE workspace_id = ?")
		.bind(c.var.workspaceId)
		.first<Customer>();

const pageAddress = (c: Context<AppEnv>) =>
	`${new URL(c.req.url).origin}/w/${c.var.workspaceId}/settings/billing`;

/** Joined in workspaces.ts, after its checks that the person is a member. */
export const billing = new Hono<AppEnv>();

/** For requests that name the customer, and nothing else that could be missing at Stripe. */
const startAgainIfGone = (c: Context<AppEnv>) => async (error: Error) => {
	if (!isGone(error)) throw error;
	await forgetCustomer(c.env, c.var.workspaceId);
	return fail(409, "Stripe no longer knows this workspace's subscription. Choose a plan again.");
};

billing.get("/", async (c) => c.json<Billing>(await summary(c)));

async function summary(c: Context<AppEnv>): Promise<Billing> {
	const db = c.env.DB;
	const [plan, subscription, customer] = await Promise.all([
		planOf(db, c.var.workspaceId),
		openSubscription(db, c.var.workspaceId),
		customerOf(c),
	]);
	const usage = {} as Billing["usage"];
	for (const [name, sql] of Object.entries(USAGE)) {
		usage[name as LimitName] =
			(await db.prepare(sql).bind(c.var.workspaceId).first<number>("count")) ?? 0;
	}
	return {
		configured: isConfigured(c.env),
		plan: plan.id,
		interval: subscription?.interval ?? null,
		status: subscription?.status ?? null,
		renewsAt: subscription?.renews_at ?? null,
		endsAt: subscription?.ends_at ?? null,
		paymentProblem: Boolean(subscription?.payment_problem),
		subscribed: Boolean(subscription),
		hasCustomer: Boolean(customer),
		usage,
	};
}

billing.use("/*", ownerOnly, async (c, next) => {
	if (!isConfigured(c.env)) return fail(409, "Billing isn't set up yet");
	await next();
});

/** Makes a page at Stripe where the owner pays for a first subscription, and answers its address. */
billing.post("/checkout", async (c) => {
	const input = await body(c, checkoutInput);
	const { env } = c;
	const { workspaceId, user } = c.var;
	const refuseSecond = async () => {
		if (await openSubscription(env.DB, workspaceId)) {
			return fail(409, "This workspace already has a subscription. Change it instead.");
		}
	};
	await refuseSecond();

	let customer = await customerOf(c);
	if (!customer) {
		const made = await stripe<{ id: string }>(env, "POST", "customers", {
			email: user.email,
			metadata: { workspace_id: workspaceId },
		});
		await env.DB.prepare(
			"INSERT INTO billing_customers (workspace_id, customer_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
		)
			.bind(workspaceId, made.id)
			.run();
		customer = await customerOf(c);
	}
	if (!customer) return fail(404, "Workspace not found");
	if (customer.checkout_id) {
		await closeCheckout(env, customer.checkout_id);
		await refuseSecond();
	}

	const price = await priceFor(env, planById(input.plan), input.interval);
	const checkout = await stripe<StripeCheckout>(env, "POST", "checkout/sessions", {
		mode: "subscription",
		customer: customer.customer_id,
		client_reference_id: workspaceId,
		line_items: [{ price: price.id, quantity: 1 }],
		subscription_data: { metadata: { workspace_id: workspaceId } },
		success_url: `${pageAddress(c)}?checkout=done`,
		cancel_url: pageAddress(c),
	}).catch(startAgainIfGone(c));
	const { meta } = await env.DB.prepare(
		"UPDATE billing_customers SET checkout_id = ? WHERE workspace_id = ? AND checkout_id IS ?",
	)
		.bind(checkout.id, workspaceId, customer.checkout_id)
		.run();
	if (!meta.changes) {
		// Another tab opened one at the same moment. Only one may stay open.
		await closeCheckout(env, checkout.id);
		return fail(409, "Another checkout was just opened. Use that one, or try again.");
	}
	return c.json({ url: checkout.url }, 201);
});

/** Makes a page at Stripe to manage the subscription. With a plan in the request, it opens at that change. */
billing.post("/portal", async (c) => {
	const { env } = c;
	const customer = await customerOf(c);
	if (!customer) return fail(409, "There is no subscription to manage yet");
	const text = await c.req.text();
	const input = text ? await body(c, checkoutInput) : null;
	const back = `${pageAddress(c)}?portal=done`;
	let change = {};
	if (input) {
		const current = await openSubscription(env.DB, c.var.workspaceId);
		if (!current) return fail(409, "There is no subscription to change");
		const price = await priceFor(env, planById(input.plan), input.interval);
		const subscription = await stripe<StripeSubscription>(
			env,
			"GET",
			`subscriptions/${current.id}`,
		).catch(startAgainIfGone(c));
		const item = subscription.items.data[0];
		if (item?.price.id === price.id) return fail(409, "The workspace is already on that plan");
		change = {
			flow_data: {
				type: "subscription_update_confirm",
				subscription_update_confirm: {
					subscription: current.id,
					items: [{ id: item?.id, price: price.id, quantity: 1 }],
				},
				after_completion: { type: "redirect", redirect: { return_url: back } },
			},
		};
	}
	const portal = await stripe<{ url: string }>(env, "POST", "billing_portal/sessions", {
		customer: customer.customer_id,
		configuration: await portalConfiguration(env),
		return_url: back,
		...change,
	}).catch(startAgainIfGone(c));
	return c.json({ url: portal.url }, 201);
});

/** Asks Stripe for the latest, for when the owner comes back before the webhook has. */
billing.post("/refresh", async (c) => {
	const customer = await customerOf(c);
	const ids = new Set<string>();
	const known = await openSubscription(c.env.DB, c.var.workspaceId);
	if (known) ids.add(known.id);
	if (customer?.checkout_id) {
		const checkout = await stripe<StripeCheckout>(
			c.env,
			"GET",
			`checkout/sessions/${customer.checkout_id}`,
		);
		if (checkout.subscription) ids.add(checkout.subscription);
	}
	for (const id of ids) {
		const result = await syncSubscription(c.env, id);
		if (result?.changedTo) {
			await record(c, "billing.plan", { plan: planById(result.changedTo as PlanId).name });
		}
	}
	return c.json<Billing>(await summary(c));
});
