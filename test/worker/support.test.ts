import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { Person } from "./client";

const stored = async (email: string) =>
	(
		await env.DB.prepare("SELECT user_id, text FROM support_messages WHERE email = ?")
			.bind(email)
			.all<{ user_id: string | null; text: string }>()
	).results;
const newEmail = () => `${crypto.randomUUID()}@example.com`;

it("takes messages from anyone, and only calls the email of a signed-in person theirs", async () => {
	const email = newEmail();
	const other = newEmail();
	const ann = new Person();
	const write = (text: string, address?: string) =>
		ann.call("POST", "/support", { text, email: address });
	expect((await write("Help", email)).status).toBe(201);
	expect((await write("Help")).status).toBe(400);
	expect((await write("  ", email)).status).toBe(400);
	expect((await write("x".repeat(5001), email)).status).toBe(400);
	await ann.signUp("Ann", { email });
	expect((await write("From my account", other)).data).toEqual({ answerTo: email });
	expect(await stored(email)).toEqual([
		{ user_id: null, text: "Help" },
		{ user_id: expect.any(String), text: "From my account" },
	]);
	expect(await stored(other)).toEqual([]);
});

it("takes five messages an hour from one address", async () => {
	const ann = new Person();
	const statuses: number[] = [];
	for (let i = 0; i < 6; i++) {
		statuses.push((await ann.call("POST", "/support", { text: "Hi", email: newEmail() })).status);
	}
	expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
});
