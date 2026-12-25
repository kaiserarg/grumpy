import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityPage } from "../../src/shared/activity";
import { type Billing, historyDays, includes, PLANS } from "../../src/shared/plans";
import type { Me } from "../../src/shared/schemas";
import app from "../../src/worker";
import { hasRoom, refreshOverdue, serversInPlan } from "../../src/worker/billing";
import type { Settings } from "../../src/worker/http";
import { encodeForm, refuseLiveKey } from "../../src/worker/stripe";
import {
	type Data,
	decodeForm,
	FakeStripe,
	invoiceOf,
	sign,
	TEST_KEY,
	TEST_WEBHOOK_SECRET,
} from "../stripe/fake";
import { Person } from "./client";

const keys: Settings = {
	STRIPE_SECRET_KEY: TEST_KEY,
	STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
};
let stripe: FakeStripe;

beforeEach(() => {
	stripe = new FakeStripe();
	vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) => {
		const request = new Request(input, init);
		if (new URL(request.url).host !== "api.stripe.com") throw new Error(`Call to ${request.url}`);
		return stripe.handle(request);
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Calls the app with the Stripe keys set. Person's own `call` has none. */
async function send(path: string, init: RequestInit, settings = keys) {
	const context = createExecutionContext();
	const request = new Request(`https://app.test/api${path}`, init);
	const response = await app.fetch(request, { ...env, ...settings }, context);
	await waitOnExecutionContext(context);
	return { status: response.status, data: (await response.json()) as Data };
}
const call = (who: Person, method: string, path: string, body?: unknown) =>
	send(path, {
		method,
		headers: { cookie: who.cookie, origin: "https://app.test", "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const webhook = (init: RequestInit) => send("/stripe/webhook", init);

/** An owner with a workspace, and shortcuts for its billing. */
async function setUp(name = "Ann") {
	const owner = new Person();
	const id = await owner.signUp(name);
	const path = `/workspaces/${id}/billing`;
	return {
		owner,
		id,
		path,
		state: async () => (await call(owner, "GET", path)).data as Billing,
		checkout: (plan = "solo", interval = "month") =>
			call(owner, "POST", `${path}/checkout`, { plan, interval }),
		/** Checks out, pays, and delivers the webhook. */
		subscribe: async (plan = "solo") => {
			const { data } = await call(owner, "POST", `${path}/checkout`, { plan, interval: "month" });
			const subscription = stripe.pay(data.url.split("/").at(-1));
			const event = await stripe.event("customer.subscription.created", subscription);
			expect((await webhook(event)).status).toBe(200);
			return subscription;
		},
		log: async () => {
			const { data } = await owner.call<ActivityPage>("GET", `/workspaces/${id}/activity`);
			return data.activity.map((line) => line.what);
		},
	};
}

async function memberOf(owner: Person, id: string, role: "admin" | "member") {
	const { data } = await owner.call<{ token: string }>("POST", `/workspaces/${id}/invites`, {
		role,
	});
	const person = new Person();
	await person.signUp("Mo", { invite: data.token });
	return person;
}

describe("without Stripe keys", () => {
	it("shows the free plan, and says billing isn't set up", async () => {
		const { owner, path } = await setUp();
		const { data } = await owner.call<Billing>("GET", path);
		expect(data).toMatchObject({
			configured: false,
			plan: "free",
			subscribed: false,
			usage: { members: 1, servers: 0 },
		});
		const wanted = { plan: "solo", interval: "month" };
		const refused = await owner.call("POST", `${path}/checkout`, wanted);
		expect(refused).toMatchObject({ status: 409, data: { error: "Billing isn't set up yet" } });
		const event = await stripe.event("invoice.paid", {});
		expect((await send("/stripe/webhook", event, {})).status).toBe(404);
	});
});

describe("who can do what", () => {
	it("keeps strangers out, and lets only the owner pay or manage", async () => {
		const { owner, id, path } = await setUp();
		const admin = await memberOf(owner, id, "admin");
		const member = await memberOf(owner, id, "member");
		const stranger = new Person();
		await stranger.signUp("Dan");
		const wanted = { plan: "solo", interval: "month" };
		for (const action of ["checkout", "portal", "refresh"]) {
			const post = (who: Person) => call(who, "POST", `${path}/${action}`, wanted);
			expect((await post(new Person())).status).toBe(401);
			expect((await post(stranger)).status).toBe(404);
			expect((await post(member)).status).toBe(403);
			expect((await post(admin)).status).toBe(403);
		}
		expect((await call(stranger, "GET", path)).status).toBe(404);
		expect((await call(member, "GET", path)).status).toBe(200);
		expect(stripe.requests).toEqual([]);
	});
});

describe("checkout", () => {
	it("sells the price in plans.ts, and the webhook turns the plan on", async () => {
		const { owner, id, path, state, checkout, log } = await setUp();
		const { status, data } = await checkout("agency", "year");
		expect(status).toBe(201);
		const session = stripe.get(data.url.split("/").at(-1));
		const price = stripe.get(session.line_items[0].price);
		expect(price).toMatchObject({
			unit_amount: PLANS[2].yearly,
			currency: "usd",
			recurring: { interval: "year" },
		});
		expect(session.success_url).toBe(`https://app.test/w/${id}/settings/billing?checkout=done`);
		expect((await state()).plan).toBe("free");

		const subscription = stripe.pay(session.id);
		await webhook(await stripe.event("checkout.session.completed", session));
		expect(await state()).toMatchObject({
			plan: "agency",
			interval: "year",
			status: "active",
			subscribed: true,
			paymentProblem: false,
			endsAt: null,
			renewsAt: subscription.items.data[0].current_period_end * 1000,
		});
		expect(await log()).toContain("changed the plan to Agency");
		expect((await checkout()).status).toBe(409);
		expect((await call(owner, "POST", `${path}/portal`)).data.url).toContain("/portal/");
	});

	it("refuses the free plan and unknown plans", async () => {
		const { checkout } = await setUp();
		expect((await checkout("free")).status).toBe(400);
		expect((await checkout("gold")).status).toBe(400);
		expect((await checkout("solo", "day")).status).toBe(400);
	});

	it("reuses products and prices, and makes a new price when the amount changed", async () => {
		await (await setUp()).checkout();
		await (await setUp()).checkout();
		const made = () => stripe.requests.filter((r) => r.method === "POST" && r.path === "prices");
		expect(made()).toHaveLength(1);
		const old = [...stripe.objects.values()].find((o) => o.lookup_key === "solo_month");
		Object.assign(old ?? {}, { unit_amount: 1 });
		await (await setUp()).checkout();
		expect(made()).toHaveLength(2);
		expect(old?.lookup_key).toBeNull();
	});

	it("leaves only one page to pay on", async () => {
		const { state, checkout } = await setUp();
		const first = (await checkout()).data.url.split("/").at(-1);
		const second = (await checkout("agency")).data.url.split("/").at(-1);
		expect(stripe.get(first).status).toBe("expired");
		// Paid, but the webhook hasn't come: the next try finds out instead of selling it again.
		stripe.pay(second);
		expect((await checkout()).status).toBe(409);
		expect((await state()).plan).toBe("agency");
	});

	it("leaves one page open when two tabs ask at once", async () => {
		const { checkout } = await setUp();
		const answers = await Promise.all([checkout(), checkout(), checkout()]);
		expect(answers.filter((a) => a.status === 201)).toHaveLength(1);
		const open = [...stripe.objects.values()].filter(
			(o) => o.id.startsWith("cs_") && o.status === "open",
		);
		expect(open).toHaveLength(1);
		expect(answers.find((a) => a.status === 201)?.data.url).toContain(open[0]?.id);
	});

	it("shows the plan to the owner who comes back before the webhook", async () => {
		const { owner, path, checkout, log } = await setUp();
		stripe.pay((await checkout()).data.url.split("/").at(-1));
		const { data } = await call(owner, "POST", `${path}/refresh`);
		expect(data).toMatchObject({ plan: "solo", subscribed: true });
		await call(owner, "POST", `${path}/refresh`);
		expect((await log()).filter((line) => line.includes("Solo"))).toHaveLength(1);
	});

	it("says so when Stripe is down, and changes nothing", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { state, checkout } = await setUp();
		stripe.down = true;
		const { status, data } = await checkout();
		expect(status).toBe(502);
		expect(data.error).toContain("Stripe couldn't do that");
		expect(await state()).toMatchObject({ plan: "free", subscribed: false });
	});
});

describe("portal", () => {
	it("opens at the change to another plan, but not to the same one", async () => {
		const { owner, path, state, subscribe } = await setUp();
		const portal = (body?: object) => call(owner, "POST", `${path}/portal`, body);
		expect((await portal()).status).toBe(409);
		const subscription = await subscribe("solo");
		expect((await portal({ plan: "solo", interval: "month" })).status).toBe(409);
		const { status, data } = await portal({ plan: "agency", interval: "year" });
		expect(status).toBe(201);
		const session = stripe.get(data.url.split("/").at(-1));
		const { price } = session.flow_data.subscription_update_confirm.items[0];
		stripe.setPrice(subscription.id, price);
		await webhook(await stripe.event("customer.subscription.updated", subscription));
		expect(await state()).toMatchObject({ plan: "agency", interval: "year" });
		// The portal's settings are made once.
		await portal();
		const made = stripe.requests.filter(
			(r) => r.method === "POST" && r.path === "billing_portal/configurations",
		);
		expect(made).toHaveLength(1);
	});
});

describe("a customer who was deleted at Stripe", () => {
	it("can start again, and doesn't keep the plan", async () => {
		const { owner, path, state, checkout, subscribe } = await setUp();
		const subscription = await subscribe();
		stripe.objects.delete(subscription.id);
		stripe.objects.delete(subscription.customer);
		const portal = await call(owner, "POST", `${path}/portal`);
		expect(portal).toMatchObject({
			status: 409,
			data: { error: expect.stringContaining("again") },
		});
		expect(await state()).toMatchObject({ plan: "free", subscribed: false, hasCustomer: false });
		expect((await checkout()).status).toBe(201);
	});

	it("can start again when nothing was paid yet", async () => {
		const { checkout } = await setUp();
		const session = stripe.get((await checkout()).data.url.split("/").at(-1));
		stripe.objects.delete(session.customer);
		expect((await checkout()).status).toBe(409);
		expect((await checkout()).status).toBe(201);
	});
});

describe("webhook", () => {
	it("refuses wrong, missing, old and changed signatures", async () => {
		const { state, subscribe } = await setUp();
		const subscription = await subscribe();
		subscription.status = "canceled";
		const type = "customer.subscription.deleted";
		const good = await stripe.event(type, subscription);
		const headers = (signature: string) => ({
			"content-type": "application/json",
			"stripe-signature": signature,
		});
		const old = Date.now() - 6 * 60 * 1000;
		const bad = [
			await stripe.event(type, subscription, "whsec_other"),
			await stripe.event(type, subscription, undefined, old),
			await stripe.event(type, subscription, undefined, Date.now() + 6 * 60 * 1000),
			{ ...good, body: `${good.body} ` },
			{ ...good, headers: headers("") },
			{ ...good, headers: headers("t=,v1=") },
			{ ...good, headers: headers((await sign(good.body)).replace("v1=", "v0=")) },
		];
		for (const init of bad) expect((await webhook(init)).status).toBe(400);
		expect((await state()).plan).toBe("solo");
		// While a secret is being replaced, there are two signatures, and one is ours.
		const [time, ours] = (await sign(good.body)).split(",");
		const two = headers(`${time},v1=${"a".repeat(64)},${ours},secret=x`);
		expect((await webhook({ ...good, headers: two })).status).toBe(200);
		expect((await state()).plan).toBe("free");
	});

	it("is the only thing that skips the CSRF check", async () => {
		const form = {
			method: "POST",
			headers: { origin: "https://evil.test", "content-type": "text/plain" },
			body: "{}",
		};
		expect((await send("/stripe/webhook", form)).data.error).toBe("Wrong signature");
		for (const path of ["/stripe/other", "/stripe", "/auth/logout", "/workspaces"]) {
			expect((await send(path, form)).status).toBe(403);
		}
	});

	it("handles an event once, even when it comes twice at the same time", async () => {
		const { id, state, subscribe, log } = await setUp();
		const subscription = await subscribe();
		subscription.status = "past_due";
		const event = await stripe.event("invoice.payment_failed", invoiceOf(subscription));
		await Promise.all([webhook(event), webhook(event)]);
		await webhook(event);
		const failures = (await log()).filter((line) => line.includes("payment"));
		expect(failures).toHaveLength(1);
		const { results } = await env.DB.prepare("SELECT text FROM outbox WHERE subject LIKE ?")
			.bind("Payment failed%")
			.all<{ text: string }>();
		expect(results.filter((m) => m.text.includes(`/w/${id}/settings/billing`))).toHaveLength(1);
		expect(await state()).toMatchObject({ plan: "solo", paymentProblem: true, status: "past_due" });
	});

	it("ends in the right state when events come out of order", async () => {
		const { state, checkout } = await setUp();
		const subscription = stripe.pay((await checkout()).data.url.split("/").at(-1));
		const created = await stripe.event("customer.subscription.created", subscription);
		subscription.status = "canceled";
		const deleted = await stripe.event("customer.subscription.deleted", subscription);
		await webhook(deleted);
		await webhook(created);
		expect(await state()).toMatchObject({ plan: "free", subscribed: false, hasCustomer: true });
	});

	it("doesn't let a slow, older answer replace a newer one", async () => {
		const { state, subscribe } = await setUp();
		const subscription = await subscribe();
		const real = fetch;
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		// The first request reads "active" now, but its answer arrives last.
		vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
			vi.stubGlobal("fetch", real);
			const answer = await real(input, init);
			await gate;
			return answer;
		});
		const slow = webhook(await stripe.event("customer.subscription.updated", subscription));
		await vi.waitFor(() => expect(fetch).toBe(real));
		await new Promise((resolve) => setTimeout(resolve, 5));
		subscription.status = "canceled";
		await webhook(await stripe.event("customer.subscription.deleted", subscription));
		release();
		await slow;
		expect((await state()).plan).toBe("free");
	});

	it("asks for the event again when Stripe can't be reached", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { state, subscribe } = await setUp();
		const subscription = await subscribe();
		subscription.status = "canceled";
		const event = await stripe.event("customer.subscription.deleted", subscription);
		stripe.down = true;
		expect((await webhook(event)).status).toBe(502);
		stripe.down = false;
		expect((await webhook(event)).status).toBe(200);
		expect((await state()).plan).toBe("free");
	});

	it("ignores events that aren't about this app's subscriptions", async () => {
		expect((await webhook(await stripe.event("charge.refunded", { id: "ch_1" }))).status).toBe(200);
		const one = { id: "in_1", parent: null };
		expect((await webhook(await stripe.event("invoice.paid", one))).status).toBe(200);
		const gone = { id: "sub_gone" };
		const event = await stripe.event("customer.subscription.updated", gone);
		expect((await webhook(event)).status).toBe(200);
	});

	it("follows a cancellation, an unpaid subscription and an invoice that can't be made", async () => {
		const { state, subscribe } = await setUp();
		const subscription = await subscribe();
		const update = async (change: object) => {
			Object.assign(subscription, change);
			await webhook(await stripe.event("customer.subscription.updated", subscription));
			return state();
		};
		const end = subscription.items.data[0].current_period_end;
		expect(await update({ cancel_at_period_end: true })).toMatchObject({
			plan: "solo",
			endsAt: end * 1000,
		});
		expect(await update({ cancel_at: end - 5 })).toMatchObject({ endsAt: (end - 5) * 1000 });
		const problem = { requires_attention: { reason: "failed_invoice_finalization" } };
		expect(await update({ collection_details: problem })).toMatchObject({
			plan: "solo",
			paymentProblem: true,
		});
		// Stripe gave up collecting: no plan, but still something to manage and pay.
		expect(await update({ status: "unpaid" })).toMatchObject({
			plan: "free",
			subscribed: true,
			paymentProblem: true,
		});
	});
});

describe("keeping up", () => {
	const settings = { ...env, ...keys };
	const pastDue = (id: string) =>
		env.DB.prepare("UPDATE subscriptions SET renews_at = ? WHERE id = ?")
			.bind(Date.now() - 2 * 60 * 60 * 1000, id)
			.run();

	it("finds out daily what a missed webhook should have said", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const [ended, deleted, renewed] = [await setUp(), await setUp(), await setUp()];
		const first = await ended.subscribe();
		const second = await deleted.subscribe();
		const third = await renewed.subscribe();
		first.status = "canceled";
		stripe.objects.delete(second.id);
		// Nothing is overdue yet, so nothing is asked.
		const asked = stripe.requests.length;
		await refreshOverdue(settings);
		expect(stripe.requests).toHaveLength(asked);

		for (const { id } of [first, second, third]) await pastDue(id);
		stripe.down = true;
		await refreshOverdue(settings);
		expect((await ended.state()).plan).toBe("solo");
		stripe.down = false;
		await refreshOverdue(settings);
		expect((await ended.state()).plan).toBe("free");
		expect(await ended.log()).toContain("changed the plan to Free");
		expect(await deleted.state()).toMatchObject({ plan: "free", subscribed: false });
		const { plan, renewsAt } = await renewed.state();
		expect(plan).toBe("solo");
		expect(renewsAt).toBeGreaterThan(Date.now());
	});

	it("sends invoices to the owner's address when it or the owner changes", async () => {
		const { owner, id, subscribe } = await setUp();
		const customer = stripe.get((await subscribe()).customer);
		const password = "correct horse battery";
		const email = `new-${id}@example.com`;
		await call(owner, "PUT", "/account/email", { email, password });
		await vi.waitFor(() => expect(customer.email).toBe(email));

		const heir = await memberOf(owner, id, "member");
		const { user } = (await heir.call<Me>("GET", "/auth/me")).data;
		await call(owner, "PUT", `/workspaces/${id}/owner`, { userId: user.id });
		await vi.waitFor(() => expect(customer.email).toBe(user.email));

		// An address chosen at Stripe stays.
		customer.email = "books@example.com";
		const asked = stripe.requests.length;
		const other = `newer-${id}@example.com`;
		await call(heir, "PUT", "/account/email", { email: other, password });
		await vi.waitFor(() => expect(stripe.requests.length).toBeGreaterThan(asked));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(customer.email).toBe("books@example.com");
	});
});

describe("member limit", () => {
	it("stops invites, sign-ups and joins at the plan's limit, and an upgrade makes room", async () => {
		const { owner, id, subscribe } = await setUp();
		const invites = `/workspaces/${id}/invites`;
		const allowed = PLANS[0].limits.members;
		const many = { role: "member", singleUse: false };
		const { data } = await owner.call<{ token: string }>("POST", invites, many);
		const people = Array.from({ length: allowed + 1 }, () => new Person());
		for (const person of people) await person.signUp("Eve");
		// Two more than fit, at the same time.
		const joins = await Promise.all(people.map((p) => p.call("POST", `/join/${data.token}`)));
		expect(joins.filter((j) => j.status === 200)).toHaveLength(allowed - 1);
		const refused = joins.find((j) => j.status !== 200);
		expect(refused).toMatchObject({
			status: 409,
			data: { error: expect.stringContaining("full") },
		});

		const late = { name: "Fay", email: "fay-full@example.com", password: "correct horse battery" };
		const signUp = () => new Person().call("POST", "/auth/signup", { ...late, invite: data.token });
		expect((await signUp()).status).toBe(409);
		expect(await owner.call("POST", invites, many)).toMatchObject({
			status: 409,
			data: { error: `The Free plan allows ${allowed} members. Upgrade or remove someone first.` },
		});
		const inside = people[joins.findIndex((j) => j.status === 200)];
		expect((await inside?.call("POST", `/join/${data.token}`))?.status).toBe(200);

		await subscribe("solo");
		expect((await signUp()).status).toBe(201);
		expect((await owner.call("POST", invites, many)).status).toBe(201);
	});
});

describe("server limit", () => {
	const add = (workspaceId: string, name: string, at: number) =>
		env.DB.prepare(
			`INSERT INTO servers (id, workspace_id, name, created_at)
			 SELECT ?2, ?1, ?2, ?3 WHERE ${hasRoom("?1", "servers")}`,
		)
			.bind(workspaceId, name, at)
			.run()
			.then(({ meta }) => meta.changes === 1);

	it("makes room with an upgrade, and after a downgrade agents keep only the first ones", async () => {
		const [{ id, state, subscribe }, other] = [await setUp(), await setUp()];
		expect(await add(id, `${id}-1`, 30)).toBe(true);
		expect(await add(id, `${id}-2`, 20)).toBe(false);
		// Another workspace's servers don't count.
		expect(await add(other.id, `${other.id}-1`, 1)).toBe(true);

		const subscription = await subscribe("solo");
		const added = await Promise.all([20, 10, 40].map((at) => add(id, `${id}-${at}`, at)));
		expect(added.filter(Boolean)).toHaveLength(2);
		expect(await serversInPlan(env.DB, id)).toHaveProperty("size", 3);

		subscription.status = "canceled";
		await webhook(await stripe.event("customer.subscription.deleted", subscription));
		// All are still there, and one can be asked.
		expect(await state()).toMatchObject({ plan: "free", usage: { servers: 3 } });
		expect([...(await serversInPlan(env.DB, id))]).toEqual([`${id}-10`]);
		expect(await add(id, `${id}-5`, 50)).toBe(false);
	});
});

describe("plans", () => {
	it("cost less by the year, and never give less for more money", () => {
		for (const [i, plan] of PLANS.entries()) {
			expect(plan.yearly).toBeLessThanOrEqual(12 * plan.monthly);
			const cheaper = PLANS[i - 1];
			if (!cheaper) continue;
			expect(plan.monthly).toBeGreaterThan(cheaper.monthly);
			expect(plan.yearly).toBeGreaterThan(cheaper.yearly);
			expect(plan.limits.servers).toBeGreaterThan(cheaper.limits.servers);
			expect(plan.limits.members).toBeGreaterThanOrEqual(cheaper.limits.members);
			expect(plan.historyDays).toBeGreaterThan(cheaper.historyDays);
		}
		expect(includes(PLANS[0])).toEqual(["1 server", "10 members", "7 days of history"]);
		expect(historyDays("free")).toBe(7);
	});
});

describe("deleting a workspace", () => {
	it("cancels its subscription first, and is refused when that fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { owner, id, subscribe } = await setUp("Gil");
		const subscription = await subscribe();
		const remove = (name: string) => call(owner, "DELETE", `/workspaces/${id}`, { name });
		expect((await remove("Wrong name")).status).toBe(400);
		stripe.down = true;
		expect((await remove("Gil's workspace")).status).toBe(502);
		stripe.down = false;
		expect(subscription.status).toBe("active");
		expect((await remove("Gil's workspace")).status).toBe(200);
		expect(subscription.status).toBe("canceled");
		const event = await stripe.event("customer.subscription.deleted", subscription);
		expect((await webhook(event)).status).toBe(200);
	});

	it("cancels it too when the owner deletes their account", async () => {
		const { owner, id, subscribe } = await setUp("Ivy");
		const subscription = await subscribe();
		const member = await memberOf(owner, id, "member");
		const password = "correct horse battery";
		// Refused while others would be left without an owner, and then nothing is cancelled.
		expect((await call(owner, "DELETE", "/account", { password })).status).toBe(409);
		expect(subscription.status).toBe("active");
		expect((await call(member, "DELETE", "/account", { password })).status).toBe(200);
		expect(subscription.status).toBe("active");
		expect((await call(owner, "DELETE", "/account", { password })).status).toBe(200);
		expect(subscription.status).toBe("canceled");
	});

	it("closes a checkout page that is still open", async () => {
		const { owner, id, checkout } = await setUp("Hal");
		const session = stripe.get((await checkout()).data.url.split("/").at(-1));
		await call(owner, "DELETE", `/workspaces/${id}`, { name: "Hal's workspace" });
		expect(session.status).toBe("expired");
	});
});

describe("settings", () => {
	it("refuses to start with a live key unless allowed", () => {
		for (const key of ["sk_live_x", "rk_live_x", " sk_live_x"]) {
			expect(() => refuseLiveKey({ STRIPE_SECRET_KEY: key })).toThrow("live key");
			refuseLiveKey({ STRIPE_SECRET_KEY: key, STRIPE_ALLOW_LIVE: "yes" });
		}
		refuseLiveKey({ STRIPE_SECRET_KEY: "sk_test_x" });
		refuseLiveKey({});
	});

	it("writes forms the way Stripe reads them", () => {
		const form = { a: { b: 1 }, c: [{ d: true }, { d: "x&y" }], e: undefined };
		expect(encodeForm(form).toString()).toBe(
			"a%5Bb%5D=1&c%5B0%5D%5Bd%5D=true&c%5B1%5D%5Bd%5D=x%26y",
		);
		expect(decodeForm(encodeForm(form))).toEqual({
			a: { b: "1" },
			c: [{ d: "true" }, { d: "x&y" }],
		});
	});
});
