import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { SignIn, TwoStep, TwoStepSetup } from "../../src/shared/two-step";
import { codeAt, stepAt } from "../../src/worker/totp";
import { Person } from "./client";

const PASSWORD = "correct horse battery";
const code = (secret: string, shift = 0) => codeAt(secret, stepAt(Date.now()) + shift);
/** Makes the code of this half minute usable again, as if time had passed. */
const wait = (secret: string) =>
	env.DB.prepare("UPDATE two_step SET last_step = 0 WHERE secret = ?").bind(secret).run();

async function withTwoStep() {
	const person = new Person();
	const email = `${crypto.randomUUID()}@example.com`;
	await person.signUp("Ann", { email });
	const setup = await person.call<TwoStepSetup>("POST", "/account/two-step", {
		password: PASSWORD,
	});
	const { secret } = setup.data;
	const on = await person.call<{ codes: string[] }>("POST", "/account/two-step/confirm", {
		code: await code(secret),
	});
	expect(on.status).toBe(200);
	await wait(secret);
	return { person, email, secret, codes: on.data.codes };
}
const logIn = (who: Person, email: string, password = PASSWORD) =>
	who.call<SignIn>("POST", "/auth/login", { email, password });
const secondStep = async (email: string) => {
	const who = new Person();
	const { data } = await logIn(who, email);
	const enter = (text: string) =>
		who.call("POST", "/auth/login/code", { token: data.codeFor, code: text });
	return { who, enter };
};
const subjects = async (email: string) =>
	(
		await env.DB.prepare("SELECT subject FROM outbox WHERE to_email = ?")
			.bind(email)
			.all<{ subject: string }>()
	).results.map((m) => m.subject);

it("makes the codes of the standard's own examples", async () => {
	// RFC 6238, appendix B, with its secret in base32. It lists eight digits, of which these are the last six.
	const secret = "gezdgnbvgy3tqojqgezdgnbvgy3tqojq";
	for (const [seconds, expected] of [
		[59, "287082"],
		[1111111109, "081804"],
		[1234567890, "005924"],
		[20000000000, "353130"],
	] as const) {
		expect(await codeAt(secret, stepAt(seconds * 1000))).toBe(expected);
	}
});

describe("two-step sign-in", () => {
	it("isn't asked for until a code was right", async () => {
		const person = new Person();
		const email = `${crypto.randomUUID()}@example.com`;
		await person.signUp("Bo", { email });
		const wrong = { password: "not my password" };
		expect((await person.call("POST", "/account/two-step", wrong)).status).toBe(403);
		const { data } = await person.call<TwoStepSetup>("POST", "/account/two-step", {
			password: PASSWORD,
		});
		expect(data.uri).toBe(
			`otpauth://totp/app.test%3A${encodeURIComponent(email)}?secret=${data.secret.toUpperCase()}&issuer=app.test`,
		);
		const early = await person.call("POST", "/account/two-step/confirm", { code: "000000" });
		expect(early.status).toBe(400);
		expect((await logIn(new Person(), email)).data.codeFor).toBeNull();
		const state = await person.call<TwoStep>("GET", "/account/two-step");
		expect(state.data).toEqual({ enabled: false, codesLeft: 0 });
	});

	it("asks for a code after the password, and takes each code once", async () => {
		const { email, secret } = await withTwoStep();
		const { who, enter } = await secondStep(email);
		expect((await who.call("GET", "/auth/me")).status).toBe(401);
		expect((await enter(await code(secret, 5))).status).toBe(400);
		expect((await who.call("GET", "/auth/me")).status).toBe(401);
		const right = await code(secret);
		const other = await secondStep(email);
		const answers = await Promise.all([
			enter(`${right.slice(0, 3)} ${right.slice(3)}`),
			other.enter(right),
		]);
		expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
		// The sign-in that was used can't be used again, not even with a new code.
		await wait(secret);
		expect((await enter(await code(secret))).status).toBe(409);
		// The clock may be a little off.
		const late = await secondStep(email);
		expect((await late.enter(await code(secret, -1))).status).toBe(200);
	});

	it("takes a recovery code once, only the owner's, and tells them", async () => {
		const { person, email, codes } = await withTwoStep();
		const other = await withTwoStep();
		expect(codes).toHaveLength(8);
		const [first = ""] = codes;
		expect((await (await secondStep(other.email)).enter(first)).status).toBe(400);
		expect((await (await secondStep(email)).enter(first.toUpperCase())).status).toBe(200);
		expect((await (await secondStep(email)).enter(first)).status).toBe(400);
		const { data } = await person.call<TwoStep>("GET", "/account/two-step");
		expect(data).toEqual({ enabled: true, codesLeft: 7 });
		await vi.waitFor(async () =>
			expect(await subjects(email)).toEqual(
				expect.arrayContaining(["Two-step sign-in is on", "A recovery code was used"]),
			),
		);

		const { data: fresh } = await person.call<{ codes: string[] }>(
			"POST",
			"/account/two-step/codes",
			{ password: PASSWORD },
		);
		expect((await (await secondStep(email)).enter(codes[1] ?? "")).status).toBe(400);
		expect((await (await secondStep(email)).enter(fresh.codes[1] ?? "")).status).toBe(200);
	});

	it("limits wrong codes, over all sign-ins together", async () => {
		const { email, secret } = await withTwoStep();
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await (await secondStep(email)).enter("no-such-code")).status);
		}
		expect(statuses.at(-2)).toBe(400);
		expect(statuses.at(-1)).toBe(429);
		expect((await (await secondStep(email)).enter(await code(secret))).status).toBe(429);
	});

	it("ends a waiting sign-in when time or the password runs out", async () => {
		const { person, email, secret } = await withTwoStep();
		const old = await secondStep(email);
		await env.DB.prepare("UPDATE half_sign_ins SET expires_at = ?")
			.bind(Date.now() - 1)
			.run();
		expect((await old.enter(await code(secret))).status).toBe(409);
		const stolen = await secondStep(email);
		const change = { current: PASSWORD, password: "another horse battery" };
		expect((await person.call("PUT", "/account/password", change)).status).toBe(200);
		expect((await stolen.enter(await code(secret))).status).toBe(409);
	});

	it("doesn't let someone in who was suspended meanwhile", async () => {
		const { email, secret } = await withTwoStep();
		const { enter } = await secondStep(email);
		await env.DB.prepare("UPDATE users SET suspended_at = 1 WHERE email = ?").bind(email).run();
		expect((await enter(await code(secret))).status).toBe(409);
	});

	it("can't be set up again or turned off without the password", async () => {
		const { person, email, secret } = await withTwoStep();
		const right = { password: PASSWORD };
		expect((await person.call("POST", "/account/two-step", right)).status).toBe(409);
		const again = await person.call("POST", "/account/two-step/confirm", {
			code: await code(secret),
		});
		expect(again.status).toBe(409);
		for (const [method, path] of [
			["DELETE", ""],
			["POST", "/codes"],
		] as const) {
			const wrong = { password: "not my password" };
			expect((await person.call(method, `/account/two-step${path}`, wrong)).status).toBe(403);
		}
		expect((await person.call("DELETE", "/account/two-step", right)).status).toBe(200);
		expect((await logIn(new Person(), email)).data.codeFor).toBeNull();
		const { data } = await person.call<TwoStep>("GET", "/account/two-step");
		expect(data).toEqual({ enabled: false, codesLeft: 0 });
	});
});
