import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import type { AdminLogLine, List, SupportMessage } from "../../src/shared/admin";
import app from "../../src/worker/index";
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

it("shows admins the open messages first, and records what they do with them", async () => {
	const boss = new Person();
	await boss.signUp("Boss", { email: "boss@example.com" });
	await env.DB.prepare("UPDATE users SET confirmed_email = email WHERE name = 'Boss'").run();
	const [first, second] = [newEmail(), newEmail()];
	const writer = new Person();
	const long = "x".repeat(1000);
	await writer.call("POST", "/support", { text: "First", email: first });
	await writer.call("POST", "/support", { text: long, email: second });
	const mine = async () => {
		const { data } = await boss.call<List<SupportMessage>>("GET", "/admin/messages");
		return data.items.filter((m) => [first, second].includes(m.email));
	};
	const before = await mine();
	expect(before.map((m) => m.email)).toEqual([second, first]);
	expect(before[0]?.text).toHaveLength(200);
	const path = `/admin/messages/${before[0]?.id}`;
	expect((await boss.call<SupportMessage>("GET", path)).data.text).toBe(long);
	await boss.call("POST", `${path}/done`);
	expect((await mine()).map((m) => [m.email, m.doneAt !== null])).toEqual([
		[first, false],
		[second, true],
	]);
	await boss.call("POST", `${path}/reopen`);
	expect((await mine()).map((m) => m.email)).toEqual([second, first]);
	const { data } = await boss.call<List<AdminLogLine>>("GET", "/admin/log");
	expect(data.items.map((line) => [line.action, line.target])).toEqual([
		["message.reopened", second],
		["message.done", second],
		["message.viewed", second],
	]);
});

it("emails the admins about it, once an hour, when it can", async () => {
	const send = vi.fn(async (_message: { to: string; subject: string }) => ({}));
	const ready = { ...env, EMAIL: { send }, EMAIL_FROM: "app@example.com" };
	const write = () =>
		app.request(
			"/api/support",
			{
				method: "POST",
				headers: { "content-type": "application/json", "cf-connecting-ip": "10.9.9.9" },
				body: JSON.stringify({ text: "Hello", email: "ann@example.com" }),
			},
			ready,
		);
	expect((await write()).status).toBe(201);
	await vi.waitFor(() => expect(send).toHaveBeenCalled());
	await write();
	await new Promise((resolve) => setTimeout(resolve, 200));
	const alerts = send.mock.calls.filter(([message]) => message.subject.startsWith("Someone wrote"));
	const to = alerts.map(([message]) => message.to);
	expect(new Set(to)).toContain("boss@example.com");
	expect(to).toHaveLength(new Set(to).size);
});
