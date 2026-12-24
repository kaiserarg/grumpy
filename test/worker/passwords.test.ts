import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { weakness } from "../../src/shared/passwords";
import { Person } from "./client";

const GUESSABLE = [
	"1234567890",
	"19871224 1987",
	"0000000000",
	"aaaaaaaaaaaa",
	"abababababab",
	"qwertyuiop",
	"qwerty123456",
	"poiuytrewq",
	"1q2w3e4r5t6y",
	"1qaz2wsx3edc",
	"abcdefghijkl",
	"password123",
	"Password2024!",
	"P@ssw0rd!!",
	"passwordpassword",
	"iloveyou1234",
	"Welcome12345",
	"!!football99",
	"Changeme-2024",
];
const FINE = [
	"correct horse battery",
	"another horse battery",
	"a new password",
	"tr0ub4dor&3x",
	"kY7#mQz2pLw",
	"zomerregen fiets",
	"пароль для кота",
	"password for the blue boat",
	"summer in Lisbon 2019",
];

describe("passwords", () => {
	it.each(GUESSABLE)("refuses %s", (password) => expect(weakness(password)).toBeTruthy());
	it.each(FINE)("allows %s", (password) => {
		expect(weakness(password, "ann.lee@example.com")).toBeNull();
	});

	it("refuses the person's own address in its forms", () => {
		const own = [
			"ann.lee@example.com",
			"annlee2024!",
			"Ann.Lee.1987",
			"Example12345",
			"example.com99",
		];
		for (const password of own) {
			expect([password, weakness(password, "ann.lee@example.com")]).toEqual([
				password,
				expect.stringContaining("email address"),
			]);
		}
		// An address without letters before the @ must not refuse everything.
		expect(weakness("correct horse battery", "123@example.com")).toBeNull();
		expect(weakness("4827 1175 3390 x7", "123@example.com")).toBeNull();
	});

	it("checks wherever a password is chosen, and a refused one doesn't use up the reset link", async () => {
		const email = `marguerite-${crypto.randomUUID().slice(0, 4)}@example.com`;
		const good = "correct horse battery";
		const own = `${email.split("@")[0]}`;
		const signUp = (password: string) =>
			new Person().call("POST", "/auth/signup", { name: "M", email, password });
		expect((await signUp("password123")).status).toBe(400);
		expect((await signUp(own)).status).toBe(400);
		const person = new Person();
		await person.signUp("M", { email });
		for (const password of ["password123", own]) {
			const change = await person.call("PUT", "/account/password", { current: good, password });
			expect(change.status).toBe(400);
		}
		await person.call("POST", "/auth/forgot", { email });
		const token = await vi.waitFor(async () => {
			const text = await env.DB.prepare(
				"SELECT text FROM outbox WHERE to_email = ? AND subject LIKE 'Reset%'",
			)
				.bind(email)
				.first<string>("text");
			return text?.match(/[0-9a-f]{64}/)?.[0] ?? Promise.reject(new Error("No link yet"));
		});
		const reset = (password: string) => person.call("POST", "/auth/reset", { token, password });
		expect((await reset(own)).status).toBe(400);
		expect((await reset("another horse battery")).status).toBe(200);
	});
});
