// Stand-ins for Google and Stripe, as their documentation describes them.

import { createHash, randomBytes } from "node:crypto";

type Answer = { status: number; body: unknown };

export class Outside {
	readonly #codes = new Map<string, { who: string; challenge: string }>();
	/** Payments that were begun: who paid, once they did. */
	readonly #sessions = new Map<string, string | null>();
	/** How each person's subscription stands. */
	readonly subscriptions = new Map<string, string>();
	/** Stripe doesn't answer. */
	away = false;

	/** What a person does on those sites. Gives where they are sent back to, or null when it is another site. */
	visit(address: string, who: string): string | null {
		const url = new URL(address, "http://here");
		const asked = url.searchParams;
		if (url.hostname === "accounts.google.com") {
			const code = randomBytes(8).toString("hex");
			this.#codes.set(code, { who, challenge: asked.get("code_challenge")! });
			return `${asked.get("redirect_uri")}?${new URLSearchParams({ code, state: asked.get("state")! })}`;
		}
		if (url.hostname === "checkout.stripe.com") {
			this.#sessions.set(url.pathname.slice(1), who);
			this.subscriptions.set(who, "active");
			return "/paid";
		}
		return null;
	}

	async answer(request: Request): Promise<Answer> {
		const { hostname, pathname } = new URL(request.url);
		const asked = new URLSearchParams(await request.text());
		if (hostname === "oauth2.googleapis.com") return this.#google(asked);
		if (hostname !== "api.stripe.com") return { status: 404, body: "Not found" };
		if (this.away || request.headers.get("authorization") !== "Bearer sk_test_0123")
			return { status: this.away ? 503 : 401, body: {} };
		return this.#stripe(request.method, pathname, asked);
	}
	#google(asked: URLSearchParams): Answer {
		const code = this.#codes.get(asked.get("code") ?? "");
		// It works only once.
		this.#codes.delete(asked.get("code") ?? "");
		const hash = createHash("sha256")
			.update(asked.get("code_verifier") ?? "")
			.digest("base64url");
		if (code?.challenge !== hash || asked.get("client_secret") !== "google-secret")
			return { status: 400, body: { error: "invalid_grant" } };
		const said = {
			iss: "https://accounts.google.com",
			aud: "google-app",
			sub: `9${code.who}`,
			email: `${code.who}@example.com`,
			email_verified: true,
		};
		return {
			status: 200,
			body: { id_token: `x.${Buffer.from(JSON.stringify(said)).toString("base64url")}.x` },
		};
	}
	#stripe(method: string, path: string, asked: URLSearchParams): Answer {
		const good = (body: unknown) => ({ status: 200, body });
		if (path === "/v1/checkout/sessions" && method === "POST") {
			if (asked.get("line_items[0][price]") !== "price_1") return { status: 400, body: {} };
			const id = `cs_test_${randomBytes(6).toString("hex")}`;
			this.#sessions.set(id, null);
			return good({ id, url: `https://checkout.stripe.com/${id}` });
		}
		const [, kind, id = ""] = /^\/v1\/(checkout\/sessions|subscriptions)\/(\w+)$/.exec(path) ?? [];
		if (kind === "checkout/sessions" && this.#sessions.has(id)) {
			const who = this.#sessions.get(id);
			return good({
				status: who ? "complete" : "open",
				subscription: who ? `sub_${who}` : null,
				customer: who ? `cus_${who}` : null,
			});
		}
		if (kind === "subscriptions") return good({ status: this.subscriptions.get(id.slice(4)) });
		if (path === "/v1/billing_portal/sessions")
			return good({ url: `https://billing.stripe.com/${asked.get("customer")}` });
		return { status: 404, body: {} };
	}
}
