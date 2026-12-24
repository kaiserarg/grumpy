// A small stand-in for Stripe's API and webhooks. No account, key or network is needed.
// The API tests put it behind `fetch`; server.ts serves it to the running app.

export const TEST_KEY = "sk_test_fake";
export const TEST_WEBHOOK_SECRET = "whsec_fake";
const VERSION = "2026-12-16.endive";

// biome-ignore lint/suspicious/noExplicitAny: Stripe's objects, which the tests reach into freely.
export type Data = Record<string, any>;

class Refusal extends Error {
	status: number;
	code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

/** a[b]=1&c[0]=2 back to { a: { b: "1" }, c: ["2"] } */
export function decodeForm(params: URLSearchParams) {
	const root: Data = {};
	for (const [key, value] of params) {
		const path = key.split(/[[\]]+/).filter(Boolean);
		let at = root;
		path.forEach((name, i) => {
			if (i === path.length - 1) at[name] = value;
			else {
				at[name] ??= /^\d+$/.test(path[i + 1] ?? "") ? [] : {};
				at = at[name];
			}
		});
	}
	return root;
}

export async function sign(payload: string, secret = TEST_WEBHOOK_SECRET, at = Date.now()) {
	const encoder = new TextEncoder();
	const time = Math.floor(at / 1000);
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${time}.${payload}`));
	const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
	return `t=${time},v1=${hex},v0=${"0".repeat(64)}`;
}

export class FakeStripe {
	/** Where Checkout and portal links point. */
	pages: string;
	/** Everything made so far, by id. */
	objects = new Map<string, Data>();
	requests: { method: string; path: string; form: Data }[] = [];
	/** Set to make the next calls fail, as when Stripe is down. */
	down = false;
	private count = 0;
	private run = Math.random().toString(36).slice(2, 8);

	constructor(pages = "https://checkout.stripe.test") {
		this.pages = pages;
	}

	private make(prefix: string, data: Data): Data {
		const id = data.id ?? `${prefix}_test_${this.run}${++this.count}`;
		const made = { created: Math.floor(Date.now() / 1000), metadata: {}, ...data, id };
		this.objects.set(id, made);
		return made;
	}

	get(id: string, kind = ""): Data {
		const found = this.objects.get(id);
		if (!found?.id.startsWith(kind)) {
			throw new Refusal(404, "resource_missing", `No such object: '${id}'`);
		}
		return found;
	}

	private all = (prefix: string) =>
		[...this.objects.values()].filter((o) => o.id.startsWith(`${prefix}_`));

	/** Answers an API request the way Stripe does. */
	async handle(request: Request): Promise<Response> {
		if (this.down) return Response.json({ error: { message: "Down" } }, { status: 500 });
		const url = new URL(request.url);
		const path = url.pathname.replace(/^\/v1\//, "");
		const text = await request.text();
		const form = decodeForm(
			request.method === "GET" ? url.searchParams : new URLSearchParams(text),
		);
		this.requests.push({ method: request.method, path, form });
		try {
			if (request.headers.get("authorization") !== `Bearer ${TEST_KEY}`) {
				throw new Refusal(401, "api_key_invalid", "Invalid API Key provided");
			}
			if (request.headers.get("stripe-version") !== VERSION) {
				throw new Refusal(400, "bad_version", "Unexpected Stripe-Version");
			}
			return Response.json(this.answer(request.method, path, form));
		} catch (error) {
			if (!(error instanceof Refusal)) throw error;
			const { status, code, message } = error;
			return Response.json({ error: { code, message } }, { status });
		}
	}

	private answer(method: string, path: string, form: Data): Data {
		const [kind = "", a = "", b = "", c = ""] = path.split("/");
		const need = (...names: string[]) => {
			for (const name of names) {
				if (form[name] === undefined) {
					throw new Refusal(400, "parameter_missing", `Missing required param: ${name}.`);
				}
			}
		};
		switch (`${method} ${kind}`) {
			case "POST customers":
				if (a) return Object.assign(this.get(a, "cus_"), form);
				return this.make("cus", form);
			case "GET customers":
				return this.get(a, "cus_");
			case "GET products":
				return this.get(a, "plan_");
			case "POST products":
				need("name");
				if (this.objects.has(form.id)) {
					throw new Refusal(400, "resource_already_exists", "Product already exists.");
				}
				return this.make("prod", form);
			case "GET prices":
				return {
					data: this.all("price").filter((p) => form.lookup_keys.includes(p.lookup_key)),
					has_more: false,
				};
			case "POST prices": {
				need("currency", "product", "unit_amount");
				this.get(form.product);
				for (const old of this.all("price")) {
					if (old.lookup_key !== form.lookup_key) continue;
					if (!form.transfer_lookup_key) {
						throw new Refusal(400, "resource_already_exists", "Lookup key in use.");
					}
					old.lookup_key = null;
				}
				return this.make("price", { ...form, unit_amount: Number(form.unit_amount) });
			}
			case "GET subscriptions":
				return this.get(a, "sub_");
			case "DELETE subscriptions":
				return Object.assign(this.get(a, "sub_"), { status: "canceled" });
			case "GET checkout":
				return this.get(b, "cs_");
			case "POST checkout": {
				if (c === "expire") {
					const session = this.get(b, "cs_");
					if (session.status !== "open") {
						throw new Refusal(
							400,
							"",
							'Only Checkout Sessions with a status in ["open"] can be expired.',
						);
					}
					return Object.assign(session, { status: "expired", url: null });
				}
				need("mode", "line_items", "success_url");
				this.get(form.customer, "cus_");
				this.get(form.line_items[0].price, "price_");
				const session = this.make("cs", { ...form, status: "open", subscription: null });
				session.url = `${this.pages}/pay/${session.id}`;
				return session;
			}
			case "GET billing_portal":
				return { data: this.all("bpc"), has_more: false };
			case "POST billing_portal": {
				if (a === "configurations") {
					need("features");
					return this.make("bpc", { ...form, active: true });
				}
				need("customer");
				this.get(form.customer, "cus_");
				const change = form.flow_data?.subscription_update_confirm;
				if (change) {
					const price = change.items[0].price;
					const update = this.get(form.configuration, "bpc_").features.subscription_update;
					const offered = update.products.flatMap((p: Data) => p.prices);
					if (!offered.includes(price)) {
						throw new Refusal(400, "", "The price isn't in the portal configuration.");
					}
					const { items } = this.get(change.subscription, "sub_");
					if (items.data[0].id !== change.items[0].id) {
						throw new Refusal(400, "", "The item isn't in the subscription.");
					}
				}
				const session = this.make("bps", form);
				session.url = `${this.pages}/portal/${session.id}`;
				return session;
			}
		}
		throw new Refusal(404, "", `Unrecognized request URL (${method} /v1/${path}).`);
	}

	/** The customer pays on the Checkout page. */
	pay(checkoutId: string) {
		const session = this.get(checkoutId, "cs_");
		if (session.status !== "open") throw new Error(`This checkout is ${session.status}`);
		const subscription = this.make("sub", {
			customer: session.customer,
			status: "active",
			metadata: session.subscription_data?.metadata ?? {},
			cancel_at: null,
			cancel_at_period_end: false,
			collection_details: null,
			items: { data: [this.make("si", {})], has_more: false },
		});
		this.setPrice(subscription.id, session.line_items[0].price);
		Object.assign(session, { status: "complete", url: null, subscription: subscription.id });
		return subscription;
	}

	/** The customer changes plan in the portal. */
	setPrice(subscriptionId: string, priceId: string) {
		const item = this.get(subscriptionId, "sub_").items.data[0];
		item.price = this.get(priceId, "price_");
		const days = item.price.recurring.interval === "year" ? 365 : 30;
		item.current_period_end = Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
	}

	/** An event as Stripe sends it: the body, and the headers with a real signature. */
	async event(type: string, object: Data, secret?: string, at?: number) {
		const id = `evt_test_${this.run}${++this.count}`;
		const body = JSON.stringify({ id, object: "event", type, data: { object } });
		const headers = {
			"content-type": "application/json; charset=utf-8",
			"stripe-signature": await sign(body, secret, at),
		};
		return { method: "POST", body, headers };
	}
}

/** An invoice, as far as the app looks at one. */
export const invoiceOf = (subscription: Data) => ({
	id: `in_${subscription.id}`,
	object: "invoice",
	parent: {
		type: "subscription_details",
		subscription_details: { subscription: subscription.id },
	},
});
