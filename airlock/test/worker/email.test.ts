import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { product } from "../../src/shared/product";
import type { Me } from "../../src/shared/schemas";
import { hashToken } from "../../src/worker/crypto";
import { deliver, type Message, sendEmail } from "../../src/worker/email";
import app from "../../src/worker/index";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
type Row = { subject: string; text: string; status: string; attempts: number; error: string };

const outbox = async (to: string) =>
	(
		await env.DB.prepare("SELECT * FROM outbox WHERE to_email = ? ORDER BY created_at")
			.bind(to)
			.all<Row>()
	).results;
/** The token in the newest message about `subject`. Waits, as some are sent after the response. */
const token = (to: string, subject: string) =>
	vi.waitFor(async () => {
		const found = (await outbox(to)).findLast((m) => m.subject.startsWith(subject));
		return found?.text.match(/[0-9a-f]{64}/)?.[0] ?? expect.fail("No message yet");
	});
const newEmail = () => `${crypto.randomUUID()}@example.com`;
const confirmed = async (email: string) =>
	!!(await env.DB.prepare("SELECT 1 FROM users WHERE email = ? AND confirmed_email = email")
		.bind(email)
		.first());
const signedUp = async () => {
	const person = new Person();
	const email = newEmail();
	await person.signUp("Ann", { email });
	return { person, email };
};

describe("password reset", () => {
	it("works once, signs out every session, and confirms the address", async () => {
		const { person, email } = await signedUp();
		const visitor = new Person();
		expect((await visitor.call("POST", "/auth/forgot", { email })).status).toBe(200);
		const input = { token: await token(email, "Reset"), password: "a brand new password" };
		expect(await confirmed(email)).toBe(false);
		expect(
			(await visitor.call("POST", "/auth/reset", { ...input, password: "short" })).status,
		).toBe(400);
		expect((await visitor.call("POST", "/auth/reset", input)).status).toBe(200);
		expect((await visitor.call("POST", "/auth/reset", input)).status).toBe(400);
		expect((await person.call("GET", "/auth/me")).status).toBe(401);
		expect(await confirmed(email)).toBe(true);
		const login = (password: string) => visitor.call("POST", "/auth/login", { email, password });
		expect((await login(PASSWORD)).status).toBe(401);
		expect((await login(input.password)).status).toBe(200);
	});

	it("answers the same for an unknown address, and sends nothing", async () => {
		const { email } = await signedUp();
		const unknown = newEmail();
		const known = await new Person().call("POST", "/auth/forgot", { email });
		expect(await new Person().call("POST", "/auth/forgot", { email: unknown })).toEqual(known);
		await token(email, "Reset");
		expect(await outbox(unknown)).toEqual([]);
	});

	it("stores no token, and refuses expired links, other links and links to an old address", async () => {
		const { email } = await signedUp();
		const visitor = new Person();
		await visitor.call("POST", "/auth/forgot", { email });
		const link = await token(email, "Reset");
		const reset = async (value: string) =>
			(await visitor.call("POST", "/auth/reset", { token: value, password: PASSWORD })).status;
		expect(
			await env.DB.prepare("SELECT 1 FROM email_tokens WHERE id = ?").bind(link).first(),
		).toBeNull();
		expect(await reset(await token(email, "Confirm"))).toBe(400);
		const check = () => visitor.call("POST", "/auth/reset/check", { token: link });
		expect(await check()).toEqual({ status: 200, data: { email } });

		const setExpiry = env.DB.prepare("UPDATE email_tokens SET expires_at = ? WHERE email = ?");
		await setExpiry.bind(Date.now() - 1, email).run();
		expect((await check()).status).toBe(400);
		expect(await reset(link)).toBe(400);
		await setExpiry.bind(Date.now() + 1000_000, email).run();
		await env.DB.prepare("UPDATE users SET email = ? WHERE email = ?")
			.bind(newEmail(), email)
			.run();
		expect((await check()).status).toBe(400);
		expect(await reset(link)).toBe(400);
	});

	it("ends when the password is changed while signed in", async () => {
		const { person, email } = await signedUp();
		await person.call("POST", "/auth/forgot", { email });
		const input = { token: await token(email, "Reset"), password: "a brand new password" };
		await person.call("PUT", "/account/password", { current: PASSWORD, password: PASSWORD });
		expect((await person.call("POST", "/auth/reset", input)).status).toBe(400);
	});

	it("sends one address no more than three an hour, without saying so", async () => {
		const { email } = await signedUp();
		for (let i = 0; i < 5; i++) {
			expect((await new Person().call("POST", "/auth/forgot", { email })).status).toBe(200);
		}
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect((await outbox(email)).filter((m) => m.subject.startsWith("Reset"))).toHaveLength(3);
	});

	it.each(["forgot", "reset", "confirm"])("limits tries of /%s", async (path) => {
		const guesser = new Person();
		let status = 0;
		// The count starts again each clock minute, so 21 tries surely have 11 in one of them.
		for (let i = 0; i < 21 && status !== 429; i++) {
			const input = { email: "nobody@example.com", token: "guess", password: PASSWORD };
			status = (await guesser.call("POST", `/auth/${path}`, input)).status;
		}
		expect(status).toBe(429);
	});
});

describe("confirming an email address", () => {
	it("needs the link and that account's session, and ends when the address changes", async () => {
		const { person, email } = await signedUp();
		const link = { token: await token(email, "Confirm") };
		const { person: stranger } = await signedUp();
		expect((await new Person().call("POST", "/auth/confirm", link)).status).toBe(401);
		expect((await stranger.call("POST", "/auth/confirm", link)).status).toBe(400);
		expect(await confirmed(email)).toBe(false);
		expect((await person.call("POST", "/auth/confirm", link)).status).toBe(200);
		expect(await confirmed(email)).toBe(true);
		expect((await person.call("POST", "/auth/confirm", link)).status).toBe(200);
		const changed = newEmail();
		await env.DB.prepare("UPDATE users SET email = ? WHERE email = ?").bind(changed, email).run();
		expect(await confirmed(changed)).toBe(false);
	});

	it("starts over when the address changes, and tells the old one", async () => {
		const { person, email } = await signedUp();
		const [next, last] = [newEmail(), newEmail()];
		const change = (to: string) =>
			person.call("PUT", "/account/email", { email: to, password: PASSWORD });
		const old = await token(email, "Confirm");
		expect((await change(next)).status).toBe(200);
		expect((await person.call("POST", "/auth/confirm", { token: old })).status).toBe(400);
		const link = { token: await token(next, "Confirm") };
		expect((await person.call("POST", "/auth/confirm", link)).status).toBe(200);
		expect((await change(last)).status).toBe(200);
		await vi.waitFor(async () =>
			expect((await outbox(next)).at(-1)?.subject).toBe("Your email address was changed"),
		);
	});

	it("doesn't flood an address with notices", async () => {
		const { person, email } = await signedUp();
		const change = (to: string) =>
			person.call("PUT", "/account/email", { email: to, password: PASSWORD });
		for (let i = 0; i < 4; i++) {
			expect((await change(newEmail())).status).toBe(200);
			expect((await change(email)).status).toBe(200);
		}
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect((await outbox(email)).filter((m) => m.subject.includes("changed"))).toHaveLength(3);
	});

	it("sends the link again, a few times", async () => {
		const { person, email } = await signedUp();
		await token(email, "Confirm");
		const again = async () => (await person.call("POST", "/auth/confirm/send")).status;
		expect([await again(), await again(), await again()]).toEqual([200, 200, 429]);
		expect(await outbox(email)).toHaveLength(3);
	});

	it("asks for it only when email can be sent, and until it is done", async () => {
		const { person, email } = await signedUp();
		const link = { token: await token(email, "Confirm") };
		const asks = async (extra: object) => {
			const init = { headers: { cookie: person.cookie } };
			const response = await app.request("https://app.test/api/auth/me", init, {
				...env,
				...extra,
			});
			return (await response.json<Me>()).confirmEmail;
		};
		const provider = { EMAIL: { send: async () => ({}) }, EMAIL_FROM: "app@example.com" };
		expect(await asks({})).toBe(false);
		expect(await asks(provider)).toBe(true);
		await person.call("POST", "/auth/confirm", link);
		expect(await asks(provider)).toBe(false);
	});
});

describe("the outbox", () => {
	const link = `https://app.test/reset/${"ab".repeat(32)}`;
	const again = (to: string) =>
		env.DB.prepare("UPDATE outbox SET next_try_at = 0 WHERE to_email = ?").bind(to).run();

	it("keeps messages waiting without a provider, and sends each once when there is one", async () => {
		const to = newEmail();
		await sendEmail(env, { to, subject: "Hi\nBcc: x", text: link });
		await deliver(env);
		expect(await outbox(to)).toMatchObject([
			{ status: "waiting", subject: "Hi Bcc: x", text: link },
		]);

		const sent: Message[] = [];
		const send = async (message: Message) => sent.push(message);
		await Promise.all([deliver(env, send), deliver(env, send)]);
		expect(sent.filter((m) => m.to === to)).toEqual([
			{ to, subject: "Hi Bcc: x", text: `${link}\n\n${product.name}` },
		]);
		expect(await outbox(to)).toMatchObject([
			{ status: "sent", text: "https://app.test/reset/[removed]" },
		]);
	});

	it("tries again later, and gives up after five times", async () => {
		const to = newEmail();
		await sendEmail(env, { to, subject: "Hi", text: "Hello" });
		const send = async () => {
			throw new Error("Mailbox full");
		};
		await deliver(env, send);
		await deliver(env, send);
		expect(await outbox(to)).toMatchObject([
			{ status: "waiting", attempts: 1, error: "Mailbox full" },
		]);
		for (let i = 0; i < 5; i++) {
			await again(to);
			await deliver(env, send);
		}
		expect(await outbox(to)).toMatchObject([{ status: "failed", attempts: 5 }]);
	});

	it("doesn't send what has gone stale", async () => {
		const to = newEmail();
		await sendEmail(env, { to, subject: "Hi", text: "Hello", goodFor: -1 });
		const send = vi.fn(async () => {});
		await deliver(env, send);
		expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ to }));
		expect(await outbox(to)).toMatchObject([{ status: "failed", error: "Too old to send" }]);
	});

	it("hands messages to Cloudflare's email binding right away when it is set up", async () => {
		const to = newEmail();
		const send = vi.fn(async (_message: object) => ({}));
		const ready = { ...env, EMAIL: { send }, EMAIL_FROM: "app@example.com" } as unknown as Env;
		await sendEmail(ready, { to, subject: "Hi", text: "Hello" });
		await vi.waitFor(() =>
			expect(send).toHaveBeenCalledWith({
				from: { name: product.name, email: "app@example.com" },
				to,
				subject: "Hi",
				text: `Hello\n\n${product.name}`,
			}),
		);
	});
});

describe("invites by email", () => {
	it("sends the link to join, and hands it out for copying", async () => {
		const { person, email } = await signedUp();
		const { data: me } = await person.call<Me>("GET", "/auth/me");
		const path = `/workspaces/${me.workspaces[0]?.id}/invites`;
		const to = newEmail();
		const input = { role: "member", email: to };
		const { status, data } = await person.call<{ token: string }>("POST", path, input);
		expect(status).toBe(201);
		expect(data).toEqual({ token: await token(to, "Ann invited you"), emailed: false });
		const guest = new Person();
		await guest.signUp("Bo", { email: to, invite: data.token });
		expect((await guest.call("POST", path, { ...input, email })).status).toBe(403);
		expect((await person.call("POST", path, { ...input, email: "nonsense" })).status).toBe(400);
	});

	it("stops at three a day to one address, and five a minute from one person", async () => {
		const { person } = await signedUp();
		const { data: me } = await person.call<Me>("GET", "/auth/me");
		const path = `/workspaces/${me.workspaces[0]?.id}/invites`;
		const invite = async (email: string) =>
			(await person.call("POST", path, { role: "member", email })).status;
		const to = newEmail();
		expect([await invite(to), await invite(to), await invite(to)]).toEqual([201, 201, 201]);
		expect([await invite(to), await invite(newEmail())]).toEqual([429, 201]);
		expect(await invite(newEmail())).toBe(429);
		expect((await person.call("POST", path, { role: "member" })).status).toBe(201);
	});

	it("still counts for an address after the sender deleted their account", async () => {
		const to = newEmail();
		const flood = async () => {
			const { person } = await signedUp();
			const { data: me } = await person.call<Me>("GET", "/auth/me");
			const path = `/workspaces/${me.workspaces[0]?.id}/invites`;
			const { status } = await person.call("POST", path, { role: "member", email: to });
			await person.call("DELETE", "/account", { password: PASSWORD });
			return status;
		};
		expect([await flood(), await flood(), await flood(), await flood()]).toEqual([
			201, 201, 201, 429,
		]);
	});

	it("doesn't let sign-ups with someone's address flood them", async () => {
		const email = newEmail();
		for (let i = 0; i < 7; i++) {
			const person = new Person();
			await person.signUp("Eve", { email });
			await person.call("DELETE", "/account", { password: PASSWORD });
		}
		await new Person().signUp("Eve", { email });
		const key = await hashToken(`confirm:to:${email}`);
		await vi.waitFor(async () => {
			const counted = env.DB.prepare("SELECT count FROM tries WHERE key = ?").bind(key);
			expect(await counted.first("count")).toBe(8);
		});
		expect((await outbox(email)).length).toBe(0);
	});
});
