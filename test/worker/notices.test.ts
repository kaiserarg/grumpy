import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
type Message = { subject: string; text: string };
const messages = async (to: string) =>
	(
		await env.DB.prepare("SELECT subject, text FROM outbox WHERE to_email = ?")
			.bind(to)
			.all<Message>()
	).results;
const received = (to: string, subject: string) =>
	vi.waitFor(async () => {
		const found = (await messages(to)).find((m) => m.subject === subject);
		if (!found) throw new Error(`No "${subject}" for ${to}`);
		return found;
	});
const signedUp = async () => {
	const person = new Person();
	const email = `${crypto.randomUUID()}@example.com`;
	await person.signUp("Ann", { email });
	return { person, email };
};

it("tells the old address about a new one, and asks the new one to confirm", async () => {
	const { person, email } = await signedUp();
	const next = `${crypto.randomUUID()}@example.com`;
	const change = { email: next, password: PASSWORD };
	expect((await person.call("PUT", "/account/email", change)).status).toBe(200);
	const notice = await received(email, "Your email address was changed");
	expect(notice.text).not.toContain(next);
	await received(next, "Confirm your email address");
});

it("sends nothing when the email stays the same or the password is wrong", async () => {
	const { person, email } = await signedUp();
	await person.call("PUT", "/account/email", { email, password: PASSWORD });
	await person.call("PUT", "/account/password", { current: "wrong", password: "a new password" });
	await person.call("PUT", "/account/password", { current: PASSWORD, password: "a new password" });
	await received(email, "Your password was changed");
	const subjects = (await messages(email)).map((m) => m.subject);
	expect(subjects.filter((s) => s.includes("changed"))).toEqual(["Your password was changed"]);
});

it("ends reset links when the password changes, and tells about a reset", async () => {
	const { person, email } = await signedUp();
	const link = async () => {
		await env.DB.prepare("DELETE FROM outbox WHERE to_email = ?").bind(email).run();
		await person.call("POST", "/auth/forgot", { email });
		return (await received(email, "Reset your password")).text.match(/[0-9a-f]{64}/)?.[0];
	};
	const old = await link();
	const change = { current: PASSWORD, password: "a new password" };
	expect((await person.call("PUT", "/account/password", change)).status).toBe(200);
	const reset = (token?: string) =>
		person.call("POST", "/auth/reset", { token, password: "another password" });
	expect((await reset(old)).status).toBe(400);
	expect((await reset(await link())).status).toBe(200);
	await received(email, "Your password was changed");
});
