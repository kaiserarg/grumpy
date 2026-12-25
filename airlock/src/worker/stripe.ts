import { CURRENCY, type Interval, PAID_PLANS, type Plan, priceOf } from "../shared/plans";
import type { Settings } from "./http";

/** Stripe changes its answers between versions, so this only moves together with the code. */
export const STRIPE_VERSION = "2026-12-16.endive";
const TOLERANCE_SECONDS = 5 * 60;

export type StripeList<T> = { data: T[]; has_more: boolean };
export type StripeSubscription = {
	id: string;
	customer: string;
	status: string;
	metadata: Record<string, string>;
	cancel_at: number | null;
	cancel_at_period_end: boolean;
	collection_details?: { requires_attention: object | null } | null;
	items: StripeList<{
		id: string;
		current_period_end: number;
		price: StripePrice;
	}>;
};
export type StripePrice = {
	id: string;
	product: string;
	unit_amount: number;
	currency: string;
	metadata: Record<string, string>;
	recurring: { interval: Interval } | null;
};
export type StripeCheckout = {
	id: string;
	url: string | null;
	status: "open" | "complete" | "expired";
	subscription: string | null;
};
type Form = { [key: string]: string | number | boolean | undefined | Form | Form[] | string[] };

export class StripeError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | undefined,
		message: string,
	) {
		super(message);
	}
}

export const isConfigured = (env: Settings) =>
	Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);

/** Real money needs a decision: a live key stops the app from starting unless STRIPE_ALLOW_LIVE is "yes". */
export function refuseLiveKey(env: Settings) {
	if (
		/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY?.trim() ?? "") &&
		env.STRIPE_ALLOW_LIVE !== "yes"
	) {
		throw new Error(
			'STRIPE_SECRET_KEY is a live key. Use a test key, or set STRIPE_ALLOW_LIVE to "yes" to charge real cards.',
		);
	}
}

/** Stripe's form encoding: { a: { b: 1 }, c: [{ d: 2 }] } is a[b]=1&c[0][d]=2. */
export function encodeForm(form: Form) {
	const params = new URLSearchParams();
	const add = (key: string, value: Form[string] | Form) => {
		if (value === undefined) return;
		if (typeof value === "object") {
			for (const [name, inner] of Object.entries(value)) add(`${key}[${name}]`, inner);
		} else params.append(key, String(value));
	};
	for (const [key, value] of Object.entries(form)) add(key, value);
	return params;
}

export async function stripe<T>(
	env: Settings,
	method: "GET" | "POST" | "DELETE",
	path: string,
	form: Form = {},
): Promise<T> {
	const params = encodeForm(form);
	const inQuery = method === "GET" && params.size > 0;
	const response = await fetch(
		`${env.STRIPE_API_URL ?? "https://api.stripe.com"}/v1/${path}${inQuery ? `?${params}` : ""}`,
		{
			method,
			headers: {
				authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
				"stripe-version": STRIPE_VERSION,
			},
			body: method === "POST" ? params : undefined,
			signal: AbortSignal.timeout(20_000),
		},
	);
	const data = (await response.json().catch(() => ({}))) as T & {
		error?: { code?: string; message?: string };
	};
	if (!response.ok) {
		const { code, message } = data.error ?? {};
		throw new StripeError(response.status, code, message ?? `Stripe answered ${response.status}`);
	}
	return data;
}

const isMissing = (error: unknown) =>
	error instanceof StripeError && error.code === "resource_missing";

/** The Stripe price for a plan. Made from plans.ts the first time, and again when the amount changes. */
export async function priceFor(env: Settings, plan: Plan, interval: Interval) {
	const key = `${plan.id}_${interval}`;
	const amount = priceOf(plan, interval);
	const found = await stripe<StripeList<StripePrice>>(env, "GET", "prices", {
		lookup_keys: [key],
		active: true,
	});
	const price = found.data[0];
	if (price?.unit_amount === amount && price.currency === CURRENCY) return price;
	const product = `plan_${plan.id}`;
	try {
		await stripe(env, "GET", `products/${product}`);
	} catch (error) {
		if (!isMissing(error)) throw error;
		await stripe(env, "POST", "products", { id: product, name: plan.name }).catch((e) => {
			// Someone else's request made it a moment ago.
			if (!(e instanceof StripeError && e.code === "resource_already_exists")) throw e;
		});
	}
	return stripe<StripePrice>(env, "POST", "prices", {
		product,
		currency: CURRENCY,
		unit_amount: amount,
		recurring: { interval },
		lookup_key: key,
		transfer_lookup_key: true,
		metadata: { plan: plan.id },
	});
}

/** The customer portal's settings: people can switch between our plans, cancel, change card and see invoices. */
export async function portalConfiguration(env: Settings) {
	const products = await Promise.all(
		PAID_PLANS.map(async (plan) => {
			const month = await priceFor(env, plan, "month");
			const year = await priceFor(env, plan, "year");
			return { product: month.product, prices: [month.id, year.id] };
		}),
	);
	const plans = products.flatMap((p) => p.prices).join(",");
	const existing = await stripe<
		StripeList<{ id: string; metadata: Record<string, string> | null }>
	>(env, "GET", "billing_portal/configurations", { active: true, limit: 100 });
	const match = existing.data.find((c) => c.metadata?.plans === plans);
	if (match) return match.id;
	const made = await stripe<{ id: string }>(env, "POST", "billing_portal/configurations", {
		metadata: { plans },
		features: {
			customer_update: { enabled: true, allowed_updates: ["email", "address", "tax_id"] },
			invoice_history: { enabled: true },
			payment_method_update: { enabled: true },
			subscription_cancel: { enabled: true, mode: "at_period_end" },
			subscription_update: {
				enabled: true,
				default_allowed_updates: ["price"],
				proration_behavior: "always_invoice",
				products,
			},
		},
	});
	return made.id;
}

/** Checks a webhook's signature on the exact bytes Stripe sent, as its documentation describes. */
export async function isFromStripe(payload: ArrayBuffer, header: string, secret: string) {
	const parts = header.split(",").map((part) => {
		const at = part.indexOf("=");
		return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
	});
	const time = parts.find(([name]) => name === "t")?.[1] ?? "";
	if (!/^\d+$/.test(time)) return false;
	if (Math.abs(Date.now() / 1000 - Number(time)) > TOLERANCE_SECONDS) return false;
	const encoder = new TextEncoder();
	const prefix = encoder.encode(`${time}.`);
	const signed = new Uint8Array(prefix.length + payload.byteLength);
	signed.set(prefix);
	signed.set(new Uint8Array(payload), prefix.length);
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	// There are several v1 signatures while the secret is being replaced. One must match.
	for (const [name, value] of parts) {
		if (name !== "v1" || !/^[0-9a-f]{64}$/i.test(value)) continue;
		const signature = Uint8Array.from(value.match(/../g) ?? [], (pair) =>
			Number.parseInt(pair, 16),
		);
		if (await crypto.subtle.verify("HMAC", key, signature, signed)) return true;
	}
	return false;
}
