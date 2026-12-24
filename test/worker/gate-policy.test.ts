import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { Rule } from "../../src/gate/policy";
import { ruleSentence } from "../../src/gate/sentences";
import type { PolicyAnswer } from "../../src/shared/rules";
import { Person } from "./client";

const rule = (more: Partial<Rule>): Rule => ({
	id: "r",
	outcome: "run",
	kinds: [],
	critical: false,
	...more,
});
const ROWS = ["database.update", "database.delete", "database.insert"];
const SMALL = rule({ kinds: ROWS, tables: ["shop/public.orders"], maxRows: 50 });
const rules = (...list: Rule[]) => ({ version: 1, rules: list });

async function admin() {
	const ann = new Person();
	const path = `/workspaces/${await ann.signUp("Ann")}/gate/policy`;
	const get = () => ann.call<PolicyAnswer>("GET", path);
	const put = (policy: unknown, more = {}) =>
		ann.call<PolicyAnswer & { error: string }>("PUT", path, { policy, ...more });
	return { ann, path, get, put };
}

it("starts without rules, and keeps those an admin saves", async () => {
	const { get, put } = await admin();
	expect((await get()).data).toEqual({ policy: rules(), updatedAt: null, updatedBy: null });
	const saved = await put(rules(SMALL));
	expect(saved.status).toBe(200);
	const { data } = await get();
	expect(data).toEqual(saved.data);
	expect(data).toMatchObject({ policy: rules(SMALL), updatedBy: "Ann" });
});

it("strangers get 404, and members can read but not change", async () => {
	const { ann, path, put, get } = await admin();
	await put(rules(SMALL));
	const stranger = new Person();
	await stranger.signUp("Stranger");
	expect((await stranger.call("GET", path)).status).toBe(404);
	expect((await stranger.call("PUT", path, { policy: rules() })).status).toBe(404);
	const invited = await ann.call<{ token: string }>(
		"POST",
		path.replace("/gate/policy", "/invites"),
		{ role: "member" },
	);
	const member = new Person();
	await member.signUp("Bo", { invite: invited.data.token });
	expect((await member.call("GET", path)).status).toBe(200);
	expect((await member.call("PUT", path, { policy: rules() })).status).toBe(403);
	expect((await get()).data.policy).toEqual(rules(SMALL));
});

it("tells the second of two people who changed the same rules", async () => {
	const { get, put } = await admin();
	const first = await put(rules(SMALL), { basedOn: null });
	expect(first.status).toBe(200);
	expect((await put(rules(), { basedOn: null })).status).toBe(409);
	const second = await put(rules(), { basedOn: first.data.updatedAt });
	expect(second.status).toBe(200);
	expect(second.data.updatedAt).toBeGreaterThan(first.data.updatedAt as number);
	expect((await put(rules(SMALL), { basedOn: first.data.updatedAt })).status).toBe(409);
	expect((await get()).data.policy).toEqual(rules());
});

it("writes a line in the activity log", async () => {
	const { ann, put } = await admin();
	await put(rules(SMALL));
	const { data } = await ann.call<{ user: { id: string } }>("GET", "/auth/me");
	const line = await env.DB.prepare(
		"SELECT details FROM activity WHERE user_id = ? AND action = 'rules.changed'",
	)
		.bind(data.user.id)
		.first("details");
	expect(line).toBe('{"rules":1}');
});

it("refuses rules that could be misread, and says why", async () => {
	const { put, get } = await admin();
	const bad: [Rule[], RegExp][] = [
		[[rule({ kinds: ["file.wirte"] })], /no operation/],
		[[rule({ kinds: ["shell.*"] })], /no operation/],
		[[rule({ kinds: ["file.write"], paths: ["srv/app"] })], /in full/],
		[[rule({ kinds: ["file.write"], paths: ["/srv/../etc/**"] })], /\.\./],
		[[rule({ kinds: ["file.write"], paths: ["/srv//app"] })], /two slashes/],
		[[rule({ kinds: ["file.write"], paths: ["/srv/\u202Eppa"] })], /hidden/],
		[[rule({ kinds: ["file.write"], paths: [] })], /at least one/],
		[[rule({ kinds: ["database.update"], paths: ["/srv/**"] })], /about files/],
		[[rule({ paths: ["/srv/**"] })], /about files/],
		[[rule({ kinds: ["database.update"], tables: ["orders"] })], /shop\/public\.orders/],
		[[rule({ kinds: ["database.*"], maxRows: 50 })], /changing rows/],
		[[rule({ kinds: ROWS, maxRows: 0 })], /1 to 1000/],
		[[rule({ kinds: ROWS, maxRows: 50, outcome: "never" })], /can't forbid/],
		[[rule({ hours: { from: 3, to: 3 } })], /different hours/],
		[[rule({ critical: true })], /waits for approval/],
		[[SMALL, SMALL], /same id/],
	];
	for (const [list, why] of bad) {
		const { status, data } = await put(rules(...list));
		expect([list, status, data.error]).toEqual([list, 400, expect.stringMatching(why)]);
	}
	expect((await get()).data.updatedAt).toBeNull();
});

it("says each rule as a sentence", () => {
	const says = (more: Partial<Rule>) => ruleSentence(rule(more));
	expect(ruleSentence(SMALL)).toBe(
		"Any change to up to 50 rows at a time in shop/public.orders runs without asking",
	);
	expect(says({ kinds: ["database.update"], maxRows: 1 })).toBe(
		"Changing up to 1 row at a time runs without asking",
	);
	expect(
		says({
			kinds: ["file.write", "file.delete"],
			paths: ["/srv/a/**", "/srv/b"],
			outcome: "never",
		}),
	).toBe("Writing or deleting files in /srv/a/** or /srv/b is never allowed");
	expect(
		says({ kinds: ["container.*"], containers: ["web"], outcome: "approve", critical: true }),
	).toBe("Anything with containers in web waits for approval on the server itself");
	expect(says({ outcome: "approve", hours: { from: 22, to: 6 } })).toBe(
		"Everything between 22:00 and 06:00 UTC waits for approval",
	);
	expect(says({ kinds: ["container.logs", "file.read"], outcome: "never" })).toBe(
		"Reading files or reading container logs is never allowed",
	);
	expect(says({ kinds: ["from.the.future"], outcome: "never" })).toBe(
		"“from.the.future” is never allowed",
	);
});
