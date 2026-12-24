import { type Context, Hono } from "hono";
import { planById } from "../../shared/plans";
import { record } from "../activity";
import { syncSubscription } from "../billing";
import { sendEmail } from "../email";
import { type AppEnv, fail } from "../http";
import { isConfigured, isFromStripe } from "../stripe";

async function tellOwner(c: Context<AppEnv>, workspaceId: string) {
	const owner = await c.env.DB.prepare(
		`SELECT users.email, workspaces.name FROM members
		 JOIN users ON users.id = members.user_id
		 JOIN workspaces ON workspaces.id = members.workspace_id
		 WHERE members.workspace_id = ? AND members.role = 'owner'`,
	)
		.bind(workspaceId)
		.first<{ email: string; name: string }>();
	if (!owner) return;
	const page = `${new URL(c.req.url).origin}/w/${workspaceId}/settings/billing`;
	await sendEmail(c.env, {
		to: owner.email,
		subject: `Payment failed for ${owner.name}`,
		text: `We couldn't collect the payment for your workspace ${owner.name}. Update your payment details here to keep your plan:\n\n${page}`,
		goodFor: 3 * 24 * 60 * 60 * 1000,
	});
}

type StripeEvent = {
	id: string;
	type: string;
	data: {
		object: {
			id: string;
			subscription?: string | null;
			parent?: { subscription_details?: { subscription?: string | null } | null } | null;
		};
	};
};

/** The events to turn on in Stripe, and where each keeps the subscription's id. */
const SUBSCRIPTION_OF: Record<
	string,
	(object: StripeEvent["data"]["object"]) => string | null | undefined
> = {
	"checkout.session.completed": (session) => session.subscription,
	"customer.subscription.created": (subscription) => subscription.id,
	"customer.subscription.updated": (subscription) => subscription.id,
	"customer.subscription.deleted": (subscription) => subscription.id,
	"customer.subscription.paused": (subscription) => subscription.id,
	"customer.subscription.resumed": (subscription) => subscription.id,
	"invoice.paid": (invoice) => invoice.parent?.subscription_details?.subscription,
	"invoice.payment_failed": (invoice) => invoice.parent?.subscription_details?.subscription,
	"invoice.finalization_failed": (invoice) => invoice.parent?.subscription_details?.subscription,
};

/** Called by Stripe, not by people. index.ts puts it before the CSRF check, so add nothing else here. */
export const webhook = new Hono<AppEnv>();

webhook.post("/webhook", async (c) => {
	const secret = c.env.STRIPE_WEBHOOK_SECRET;
	if (!isConfigured(c.env) || !secret) return fail(404, "Billing isn't set up");
	const payload = await c.req.arrayBuffer();
	if (!(await isFromStripe(payload, c.req.header("stripe-signature") ?? "", secret))) {
		return fail(400, "Wrong signature");
	}
	const event = JSON.parse(new TextDecoder().decode(payload)) as StripeEvent;
	const subscriptionId = SUBSCRIPTION_OF[event.type]?.(event.data.object);
	if (!subscriptionId) return c.json({ ok: true });
	const seen = await c.env.DB.prepare("SELECT 1 FROM stripe_events WHERE id = ?")
		.bind(event.id)
		.first();
	if (seen) return c.json({ ok: true });

	// If this throws, Stripe gets an error, and sends the event again later.
	const result = await syncSubscription(c.env, subscriptionId, event.id);
	if (result) {
		const where = { workspaceId: result.workspaceId, userId: null };
		if (result.changedTo) {
			await record(c, "billing.plan", { plan: planById(result.changedTo).name }, where);
		}
		if (event.type === "invoice.payment_failed" && result.first) {
			await record(c, "billing.failed", {}, where);
			await tellOwner(c, result.workspaceId);
		}
	}
	return c.json({ ok: true });
});
