import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
	AdminLogLine,
	AdminWorkspace,
	AdminWorkspaceDetails,
	Email,
	EmailDetails,
	List,
	Overview,
	PersonDetails,
	Person as PersonRow,
} from "../../src/shared/admin";
import type { Me } from "../../src/shared/schemas";
import { isAdminEmail } from "../../src/worker/admins";
import { sendEmail } from "../../src/worker/email";
import { codeAt, stepAt } from "../../src/worker/totp";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
const boss = new Person();
let bossId = "";

/** Puts what the confirm link writes. The link itself is tested in email.test.ts. */
const confirm = (email: string) =>
	env.DB.prepare("UPDATE users SET confirmed_email = email WHERE email = ?").bind(email).run();
const meOf = async (person: Person) => (await person.call<Me>("GET", "/auth/me")).data;
const someone = async (name: string) => {
	const person = new Person();
	const email = `${crypto.randomUUID()}@example.com`;
	const workspace = await person.signUp(name, { email, workspace: `${name} Co` });
	return { person, email, workspace, id: (await meOf(person)).user.id };
};
const log = async () =>
	(await boss.call<List<AdminLogLine>>("GET", "/admin/log")).data.items.map(
		(line) => `${line.who} ${line.action} ${line.target}`,
	);

beforeAll(async () => {
	await boss.signUp("Boss", { email: "boss@example.com" });
	bossId = (await meOf(boss)).user.id;
	await confirm("boss@example.com");
});

describe("who gets in", () => {
	it("isn't fooled by an address that someone only typed", async () => {
		const impostor = new Person();
		await impostor.signUp("Second", { email: "second@example.com" });
		expect((await impostor.call("GET", "/admin/overview")).status).toBe(404);
		expect((await meOf(impostor)).admin).toBe(false);

		// Nor by proving one address, and then changing to an admin's.
		const changer = await someone("Cy");
		await confirm(changer.email);
		await impostor.call("PUT", "/account/email", {
			email: `${crypto.randomUUID()}@example.com`,
			password: PASSWORD,
		});
		const change = { email: "second@example.com", password: PASSWORD };
		expect((await changer.person.call("PUT", "/account/email", change)).status).toBe(200);
		expect((await changer.person.call("GET", "/admin/overview")).status).toBe(404);

		await confirm("second@example.com");
		expect((await changer.person.call("GET", "/admin/overview")).status).toBe(200);
		expect((await meOf(changer.person)).admin).toBe(true);
	});

	it("reads the setting strictly", () => {
		const has = (ADMIN_EMAILS: string | undefined, email: string) =>
			isAdminEmail({ ...env, ADMIN_EMAILS }, email);
		expect(has(" A@example.com ,b@example.com", "a@example.com")).toBe(true);
		expect(has("ba@example.com", "a@example.com")).toBe(false);
		expect(has(undefined, "a@example.com")).toBe(false);
		expect(has(",", "")).toBe(false);
	});
});

describe("reading", () => {
	it("counts people, sign-ups and who is active", async () => {
		const before = (await boss.call<Overview>("GET", "/admin/overview")).data;
		const old = await someone("Old");
		await env.DB.prepare("UPDATE users SET created_at = ?, last_seen_at = ? WHERE id = ?")
			.bind(Date.now() - 40 * 86_400_000, Date.now() - 8 * 86_400_000, old.id)
			.run();
		await (await someone("New")).person.call("POST", "/auth/logout");
		const { data } = await boss.call<Overview>("GET", "/admin/overview");
		expect(data.people).toBe(before.people + 2);
		expect(data.workspaces).toBe(before.workspaces + 2);
		// Still active after signing out.
		expect(data.active).toBe(before.active + 1);
		expect(data.signups).toHaveLength(30);
		expect(data.signups.at(-1)?.day).toBe(new Date().toISOString().slice(0, 10));
		const total = (o: Overview) => o.signups.reduce((sum, { count }) => sum + count, 0);
		expect(total(data)).toBe(total(before) + 1);
	});

	it("finds people and workspaces, and opens them", async () => {
		const zoe = await someone("Zoë 100%");
		const find = async <T>(what: string, q: string) =>
			(await boss.call<List<T>>("GET", `/admin/${what}?q=${encodeURIComponent(q)}`)).data.items;
		for (const q of ["zoë 1", zoe.email.toUpperCase(), zoe.id, "0%"]) {
			expect((await find<PersonRow>("people", q)).map((p) => p.id)).toEqual([zoe.id]);
		}
		expect(await find("people", "_")).toEqual([]);
		expect(await find("people", `${"long".repeat(40)}`)).toEqual([]);
		expect(await find<AdminWorkspace>("workspaces", "Zoë 100% co")).toMatchObject([
			{ id: zoe.workspace, name: "Zoë 100% Co", members: 1 },
		]);

		const person = (await boss.call<PersonDetails>("GET", `/admin/people/${zoe.id}`)).data;
		expect(person).toMatchObject({ email: zoe.email, confirmed: false, admin: false });
		expect(person.workspaces).toMatchObject([{ id: zoe.workspace, role: "owner" }]);
		const opened = await boss.call<AdminWorkspaceDetails>(
			"GET",
			`/admin/workspaces/${zoe.workspace}`,
		);
		expect(opened.data.people).toMatchObject([{ id: zoe.id, role: "owner", suspended: false }]);
		for (const path of [`people/${zoe.id}`, `workspaces/${zoe.workspace}`]) {
			const { data } = await boss.call<{ activity: object[] }>("GET", `/admin/${path}/activity`);
			expect(data.activity).toHaveLength(1);
		}
		expect((await boss.call("GET", "/admin/people/x")).status).toBe(404);
		expect((await boss.call("GET", "/admin/workspaces/x")).status).toBe(404);
	});

	it("shows plans, and counts who pays", async () => {
		const before = (await boss.call<Overview>("GET", "/admin/overview")).data.paying;
		for (const [status, problem] of [
			["past_due", 1],
			["trialing", 0],
			["canceled", 0],
		] as const) {
			const { workspace } = await someone("Kit");
			await env.DB.prepare(
				"INSERT INTO subscriptions VALUES (?, ?, 'solo', 'month', ?, 0, 0, ?, 0)",
			)
				.bind(`sub-${workspace}`, workspace, status, problem)
				.run();
			const { data } = await boss.call<AdminWorkspaceDetails>(
				"GET",
				`/admin/workspaces/${workspace}`,
			);
			expect(data.plan).toBe(status === "canceled" ? "free" : "solo");
			expect(data.paymentProblem).toBe(problem === 1);
		}
		const { data: after } = await boss.call<Overview>("GET", "/admin/overview");
		expect([after.paying, after.paymentProblems]).toEqual([before + 1, 1]);
		const problems = await boss.call<List<AdminWorkspace>>("GET", "/admin/workspaces?show=problem");
		expect(problems.data.items.map((w) => w.name)).toEqual(["Kit Co"]);
	});

	it("pages through long lists without gaps or repeats", async () => {
		const now = Date.now();
		await env.DB.batch(
			Array.from({ length: 60 }, (_, i) =>
				env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").bind(
					`many-${i}`,
					`Many ${i}`,
					now,
				),
			),
		);
		const page = async (n: number) =>
			(await boss.call<List<AdminWorkspace>>("GET", `/admin/workspaces?q=Many&page=${n}`)).data;
		const [one, two] = [await page(1), await page(2)];
		expect([one.items.length, one.more, two.items.length, two.more]).toEqual([50, true, 10, false]);
		expect(new Set([...one.items, ...two.items].map((w) => w.id)).size).toBe(60);
		for (const bad of ["0", "-1", "1.5", "x"]) {
			expect((await boss.call("GET", `/admin/people?page=${bad}`)).status).toBe(400);
		}
	});

	it("points out messages that nobody has dealt with", async () => {
		const { person } = await someone("Mia");
		const open = async () =>
			(await boss.call<Overview>("GET", "/admin/overview")).data.openMessages;
		const before = await open();
		await person.call("POST", "/support", { text: "Please help" });
		expect(await open()).toBe(before + 1);
		await env.DB.prepare("UPDATE support_messages SET done_at = 1").run();
		expect(await open()).toBe(0);
	});

	it("points out failed emails, and lists only those", async () => {
		await sendEmail(env, { to: "lost@example.com", subject: "Lost", text: "T" });
		await env.DB.prepare(
			"UPDATE outbox SET status = 'failed' WHERE to_email = 'lost@example.com'",
		).run();
		expect((await boss.call<Overview>("GET", "/admin/overview")).data.failedEmails).toBe(1);
		const failed = await boss.call<List<Email>>("GET", "/admin/emails?show=failed");
		expect(failed.data.items.map((email) => email.subject)).toEqual(["Lost"]);
	});

	it("shows the outbox, with the text only in an opened message", async () => {
		await sendEmail(env, { to: "kim@example.com", subject: "Hello", text: "The secret link" });
		const { data } = await boss.call<List<Email>>("GET", "/admin/emails");
		const email = data.items.find((e) => e.to === "kim@example.com");
		expect(email).toMatchObject({ subject: "Hello", status: "waiting" });
		expect(JSON.stringify(data)).not.toContain("secret link");
		const opened = await boss.call<EmailDetails>("GET", `/admin/emails/${email?.id}`);
		expect(opened.data.text).toBe("The secret link");
		expect(await log()).toContain("Boss email.viewed “Hello” to kim@example.com");
	});
});

describe("suspending", () => {
	it("signs the person out, keeps them out, and can be undone", async () => {
		const { person, email, id } = await someone("Sue");
		const login = () => new Person().call("POST", "/auth/login", { email, password: PASSWORD });
		expect((await boss.call("POST", `/admin/people/${id}/suspend`)).status).toBe(200);
		expect((await person.call("GET", "/auth/me")).status).toBe(401);
		expect(await login()).toMatchObject({
			status: 403,
			data: { error: expect.stringContaining("This account is suspended") },
		});
		// Someone guessing passwords doesn't learn about it.
		const wrong = { email, password: "not the password" };
		expect((await new Person().call("POST", "/auth/login", wrong)).status).toBe(401);
		// Doing it twice is one line in the log.
		await boss.call("POST", `/admin/people/${id}/suspend`);
		expect((await boss.call("POST", `/admin/people/${id}/restore`)).status).toBe(200);
		expect((await login()).status).toBe(200);
		const lines = (await log()).filter((line) => line.includes(email));
		expect(lines).toEqual([
			`Boss person.restored Sue (${email})`,
			`Boss person.suspended Sue (${email})`,
		]);
	});

	it("doesn't accept a session that a sign-in made at the same moment", async () => {
		const { person, id } = await someone("Tim");
		await env.DB.prepare("UPDATE users SET suspended_at = 1 WHERE id = ?").bind(id).run();
		expect((await person.call("GET", "/auth/me")).status).toBe(401);
	});

	it("refuses to suspend an admin", async () => {
		expect((await boss.call("POST", `/admin/people/${bossId}/suspend`)).status).toBe(409);
		expect((await boss.call("GET", "/admin/overview")).status).toBe(200);
	});
});

it("turns off two-step sign-in for someone who lost their phone, and tells them", async () => {
	const { person, email, id } = await someone("Una");
	const { data } = await person.call<{ secret: string }>("POST", "/account/two-step", {
		password: PASSWORD,
	});
	const code = await codeAt(data.secret, stepAt(Date.now()));
	await person.call("POST", "/account/two-step/confirm", { code });
	const login = async () =>
		(await new Person().call("POST", "/auth/login", { email, password: PASSWORD })).data;
	const isOn = async () =>
		(await boss.call<PersonDetails>("GET", `/admin/people/${id}`)).data.twoStep;
	expect(await login()).toEqual({ codeFor: expect.any(String) });
	expect(await isOn()).toBe(true);
	const off = () => boss.call("POST", `/admin/people/${id}/two-step-off`);
	expect((await off()).status).toBe(200);
	expect((await off()).status).toBe(200);
	expect(await login()).toEqual({ codeFor: null });
	expect(await isOn()).toBe(false);
	const lines = (await log()).filter((line) => line.includes("two_step"));
	expect(lines).toEqual([`Boss person.two_step_off Una (${email})`]);
	await vi.waitFor(async () => {
		const notice = env.DB.prepare("SELECT 1 FROM outbox WHERE to_email = ? AND subject LIKE ?");
		expect(await notice.bind(email, "We turned off%").first()).toBeTruthy();
	});
});

it("records searches and visits, once per visit, without keeping deleted people's data", async () => {
	const { person, email, id, workspace } = await someone("Lou");
	await boss.call("GET", `/admin/people?q=${email}`);
	await boss.call("GET", `/admin/people/${id}`);
	await boss.call("GET", `/admin/people/${id}/activity`);
	await boss.call("GET", `/admin/workspaces/${workspace}`);
	expect((await log()).slice(0, 3)).toEqual([
		"Boss workspace.viewed Lou Co",
		`Boss person.viewed Lou (${email})`,
		`Boss people.searched “${email}”`,
	]);
	await person.call("DELETE", "/account", { password: PASSWORD });
	expect((await log()).slice(0, 2)).toEqual([
		"Boss workspace.viewed a deleted workspace",
		"Boss person.viewed a deleted account",
	]);
});
