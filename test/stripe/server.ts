// Serves the fake Stripe to an app that is running, with pages to pay and to manage a plan.
// Usage: node test/stripe/server.ts [port] [address of the app]
// The app needs these in .dev.vars: see "Billing" in the README.
import { createServer } from "node:http";
import { FakeStripe, invoiceOf } from "./fake.ts";

const [port = "5390", app = "http://localhost:5173"] = process.argv.slice(2);
const fake = new FakeStripe(`http://localhost:${port}`);

const send = async (type: string, object: object) => {
	const answer = await fetch(`${app}/api/stripe/webhook`, await fake.event(type, object));
	console.log(type, answer.status);
};

/** What the buttons on the pages do. Each answers where the person goes next. */
async function press(path: string, form: URLSearchParams) {
	const [, page, id = ""] = path.split("/");
	if (page === "pay") {
		const session = fake.get(id);
		await send("customer.subscription.created", fake.pay(id));
		await send("checkout.session.completed", session);
		return session.success_url;
	}
	const session = fake.get(id);
	const subscription = [...fake.objects.values()].find(
		(o) => o.id.startsWith("sub_") && o.customer === session.customer && o.status !== "canceled",
	);
	if (subscription) {
		const change = session.flow_data?.subscription_update_confirm;
		const action = form.get("do");
		if (action === "confirm" && change) fake.setPrice(subscription.id, change.items[0].price);
		if (action === "cancel") {
			subscription.cancel_at = subscription.items.data[0].current_period_end;
		}
		if (action === "end") subscription.status = "canceled";
		if (action === "fail") subscription.status = "past_due";
		if (action === "fix") subscription.status = "active";
		await send("customer.subscription.updated", subscription);
		if (action === "fail") await send("invoice.payment_failed", invoiceOf(subscription));
	}
	return session.return_url;
}

function show(path: string) {
	const [, page, id = ""] = path.split("/");
	const session = fake.get(id);
	const button = (action: string, label: string) =>
		`<p><button name="do" value="${action}">${label}</button></p>`;
	const buttons =
		page === "pay"
			? button("pay", "Pay")
			: (session.flow_data ? button("confirm", "Confirm change") : "") +
				button("cancel", "Cancel at period end") +
				button("end", "Cancel now") +
				button("fail", "Make a payment fail") +
				button("fix", "Update card") +
				button("back", "Return");
	const price = page === "pay" ? fake.get(session.line_items[0].price).lookup_key : "";
	return `<!doctype html><html lang="en"><title>Fake Stripe</title>
		<h1>Fake Stripe</h1><p>${price}</p><form method="post">${buttons}</form></html>`;
}

createServer(async (incoming, outgoing) => {
	const chunks: Buffer[] = [];
	for await (const chunk of incoming) chunks.push(chunk);
	const body = Buffer.concat(chunks).toString();
	const { method = "GET", url = "/" } = incoming;
	if (url === "/favicon.ico") return outgoing.writeHead(404).end();
	try {
		if (url.startsWith("/v1/")) {
			const answer = await fake.handle(
				new Request(`http://localhost${url}`, {
					method,
					headers: incoming.headers as Record<string, string>,
					body: body || undefined,
				}),
			);
			outgoing.writeHead(answer.status, { "content-type": "application/json" });
			outgoing.end(await answer.text());
		} else if (method === "POST") {
			outgoing.writeHead(303, { location: await press(url, new URLSearchParams(body)) }).end();
		} else {
			const page = show(url);
			outgoing.writeHead(200, { "content-type": "text/html" }).end(page);
		}
	} catch (error) {
		outgoing.writeHead(500).end(String(error));
	}
}).listen(Number(port), () => console.log(`Fake Stripe on http://localhost:${port}, app ${app}`));
