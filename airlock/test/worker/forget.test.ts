import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import type { Me } from "../../src/shared/schemas";
import { sendEmail } from "../../src/worker/email";
import { KEPT } from "../../src/worker/forget";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
const run = (sql: string, ...values: unknown[]) =>
	env.DB.prepare(sql)
		.bind(...values)
		.run();
const count = (sql: string, ...values: unknown[]) =>
	env.DB.prepare(sql)
		.bind(...values)
		.first<number>("count");

async function tables() {
	const { results } = await env.DB.prepare(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'",
	).all<{ name: string }>();
	return results.map(({ name }) => name);
}

/** Every `table.column` that has one of the words somewhere in it. */
async function find(words: string[]) {
	const found = new Set<string>();
	for (const table of await tables()) {
		const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all();
		for (const row of results) {
			for (const [column, value] of Object.entries(row)) {
				const text = String(value).toLowerCase();
				if (words.some((word) => text.includes(word.toLowerCase())))
					found.add(`${table}.${column}`);
			}
		}
	}
	return found;
}

async function signedUp() {
	const person = new Person();
	const name = `Name${crypto.randomUUID().slice(0, 8)}`;
	const email = `${crypto.randomUUID()}@example.com`;
	const workspace = await person.signUp(name, { email, workspace: "Some Co" });
	const { id } = (await person.call<Me>("GET", "/auth/me")).data.user;
	return { person, name, email, workspace, id };
}
const remove = async ({ person }: { person: Person }) =>
	(await person.call("DELETE", "/account", { password: PASSWORD })).status;

it("leaves nothing personal behind, except what is listed", async () => {
	const host = await signedUp();
	const invite = async (extra: object) =>
		(
			await host.person.call<{ token: string }>("POST", `/workspaces/${host.workspace}/invites`, {
				role: "admin",
				...extra,
			})
		).data.token;
	const ann = await signedUp();
	const words = [ann.id, ann.email, ann.name];

	// Ann does everything that stores something about a person.
	await ann.person.call("POST", `/join/${await invite({})}`);
	await invite({ email: ann.email });
	const colleague = { role: "member", email: `${crypto.randomUUID()}@example.com` };
	await ann.person.call("POST", `/workspaces/${host.workspace}/invites`, colleague);
	await ann.person.call("POST", "/auth/forgot", { email: ann.email });
	await ann.person.call("POST", "/support", { text: "Hello" });
	await new Person().call("POST", "/support", { text: "Can't sign in", email: ann.email });
	await host.person.call("PATCH", `/workspaces/${host.workspace}/members/${ann.id}`, {
		role: "member",
	});
	await run("UPDATE users SET confirmed_email = email WHERE id = ?", ann.id);
	await run(
		"INSERT INTO admin_log (admin_id, action, target, created_at) VALUES (?1, 'search', ?2, 1), (?1, 'person', ?1, 1)",
		ann.id,
		ann.email.toUpperCase(),
	);
	await run("INSERT INTO two_step (user_id, secret) VALUES (?, 'x')", ann.id);
	await run("INSERT INTO recovery_codes (id, user_id) VALUES (?, ?)", crypto.randomUUID(), ann.id);
	await run(
		"INSERT INTO half_sign_ins (id, user_id, expires_at) VALUES (?, ?, ?)",
		crypto.randomUUID(),
		ann.id,
		Date.now() + 60_000,
	);
	await run(
		"INSERT INTO devices (id, workspace_id, user_id, name, public_key, key_id, created_at) VALUES (?1, ?2, ?3, 'Phone', 'x', ?1, 1)",
		crypto.randomUUID(),
		host.workspace,
		ann.id,
	);
	await run(
		`INSERT INTO alerts (id, workspace_id, user_id, session_id, endpoint, p256dh, auth, origin, created_at)
		 SELECT 'alert', ?, user_id, id, 'x', 'x', 'x', 'x', 1 FROM sessions WHERE user_id = ? LIMIT 1`,
		host.workspace,
		ann.id,
	);
	await run(
		"INSERT INTO agent_tokens (id, workspace_id, name, created_by, created_at) VALUES (?, ?, 'Agent', ?, 1)",
		crypto.randomUUID(),
		host.workspace,
		ann.id,
	);
	await run("INSERT INTO policies VALUES (?, '{}', ?, 1)", host.workspace, ann.id);
	await vi.waitFor(async () => {
		const sql = "SELECT count(*) AS count FROM email_tokens WHERE user_id = ?";
		expect(await count(sql, ann.id)).toBeGreaterThan(0);
	});

	// A new table about people must be filled above, or this test wouldn't notice what it keeps.
	const before = new Set([...(await find(words))].map((place) => place.split(".")[0]));
	for (const table of await tables()) {
		const { results } = await env.DB.prepare(`PRAGMA foreign_key_list(${table})`).all<{
			table: string;
		}>();
		if (results.some((link) => link.table === "users")) expect(before).toContain(table);
	}

	expect(await remove(ann)).toBe(200);
	const after = [...(await find(words))].filter((place) => !(place in KEPT));
	expect(after).toEqual([]);
	// Only ids stay in the logs.
	const { results } = await env.DB.prepare(
		"SELECT target AS text FROM admin_log UNION ALL SELECT details FROM activity",
	).all<{ text: string }>();
	const logs = JSON.stringify(results).toLowerCase();
	expect(logs).not.toContain(ann.email);
	expect(logs).not.toContain(ann.name.toLowerCase());
});

it("keeps everything when the account can't be deleted", async () => {
	const owner = await signedUp();
	const { data } = await owner.person.call<{ token: string }>(
		"POST",
		`/workspaces/${owner.workspace}/invites`,
		{ role: "member" },
	);
	await new Person().signUp("Guest", { invite: data.token });
	await sendEmail(env, { to: owner.email, subject: "Hello", text: "Hello" });
	expect(await remove(owner)).toBe(409);
	const sql = "SELECT count(*) AS count FROM outbox WHERE to_email = ?";
	expect(await count(sql, owner.email)).toBeGreaterThan(0);
});

it("doesn't delete what belongs to the real owner of an address", async () => {
	const email = `${crypto.randomUUID()}@example.com`;
	await new Person().call("POST", "/support", { text: "Please help", email });
	await sendEmail(env, { to: email, subject: "An invite", text: "Hello" });
	await run("UPDATE outbox SET created_at = created_at - 1000 WHERE to_email = ?", email);
	const impostor = new Person();
	await impostor.signUp("Impostor", { email });
	expect(await remove({ person: impostor })).toBe(200);
	const messages = "SELECT count(*) AS count FROM support_messages WHERE email = ?";
	expect(await count(messages, email)).toBe(1);
	const emails =
		"SELECT count(*) AS count FROM outbox WHERE subject = 'An invite' AND to_email = ?";
	expect(await count(emails, email)).toBe(1);
});
