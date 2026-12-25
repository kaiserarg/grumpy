// Paying for a hosted memory. Stripe has the cards and the bills, and we ask it how things stand: so nothing
// that someone sends us can say that they paid.

const API = "https://api.stripe.com/v1";
type Known = { STRIPE_KEY?: string; STRIPE_PRICE?: string; PAYMENTS?: string };

/** Real money only moves when PAYMENTS says so as well. A key alone could be the wrong one. */
export function isOn(env: Known): boolean {
	const { STRIPE_KEY: key, STRIPE_PRICE: price, PAYMENTS: mode } = env;
	return !!key && !!price && (/^[sr]k_test_/.test(key) || mode === "live");
}
async function call<T>(env: Known, path: string, body?: Record<string, string>): Promise<T> {
	const answer = await fetch(`${API}${path}`, {
		...(body && { method: "POST", body: new URLSearchParams(body) }),
		headers: { authorization: `Bearer ${env.STRIPE_KEY}` },
		signal: AbortSignal.timeout(10_000),
	});
	if (!answer.ok) throw new Error(`Stripe answered with an error (${answer.status}).`);
	return (await answer.json()) as T;
}
export const checkout = (env: Known, origin: string) =>
	call<{ id: string; url: string }>(env, "/checkout/sessions", {
		mode: "subscription",
		"line_items[0][price]": env.STRIPE_PRICE!,
		"line_items[0][quantity]": "1",
		success_url: `${origin}/paid`,
		cancel_url: `${origin}/start`,
	});
export type Paid = { subscription: string; customer: string };
/** Null while it isn't paid. */
export async function paidWith(env: Known, session: string): Promise<Paid | null> {
	const { status, subscription, customer } = await call<{
		status: string;
		subscription: string | null;
		customer: string | null;
	}>(env, `/checkout/sessions/${encodeURIComponent(session)}`);
	return status === "complete" && subscription && customer ? { subscription, customer } : null;
}
/** Someone whose card failed has the time that Stripe gives them to put that right. */
export const isActive = async (env: Known, subscription: string) =>
	["active", "trialing", "past_due"].includes(
		(await call<{ status: string }>(env, `/subscriptions/${encodeURIComponent(subscription)}`)).status,
	);
/** Where someone changes their card or stops paying. */
export const portal = (env: Known, customer: string, origin: string) =>
	call<{ url: string }>(env, "/billing_portal/sessions", { customer, return_url: `${origin}/connected` });
