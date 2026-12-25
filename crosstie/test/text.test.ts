import { describe, expect, test } from "vitest";
import { clashes, oneLine, problem, repeats, said, tokensIn } from "../src/text.ts";
import type { Kind } from "../src/types.ts";

const say = (claim: string, kind: Kind = "fact", ...paths: string[]) =>
	said({ claim, kind, ties: paths.map((path) => ({ path })) });
const by = { agent: "test", trust: "agent" as const };

describe("a repeat", () => {
	test.each([
		["The server listens on port 8787.", "the server listens on port `8787`"],
		["Tests must never use the network", "Tests never use the network"],
		["Every model call goes through dispatch", "Every model call must go through `dispatch`."],
		["The cache expires after 30 minutes", "The cache is expired after 30 minutes"],
		["Don't use jsdom in the chat tests", "Never use jsdom in the chat tests"],
		// It says less than what is known.
		["Migrations run at start", "Migrations run at start, in order"],
	])("%s = %s", (fresh, old) => expect(repeats(say(fresh), say(old))).toBe(true));

	test.each([
		["The server listens on port 8787", "The server listens on port 8788"],
		["Tests use the network", "Tests never use the network"],
		["Load the settings before the migrations", "Load the settings after the migrations"],
		["The worker calls the server", "The server calls the worker"],
		["Backups are copied to the bucket nightly", "Backups are copied from the bucket nightly"],
		["Sessions end after 30 minutes", "Sessions end after 30 minutes unless remembered"],
		[
			"The staging server restarts every night to clear the shared upload cache",
			"The production server restarts every night to clear the shared upload cache",
		],
		// It adds something.
		["Migrations run at start, in order of their number", "Migrations run at start"],
	])("%s ≠ %s", (fresh, old) => expect(repeats(say(fresh), say(old))).toBe(false));

	test("the same words about two files, or as a failure, are two things", () => {
		const claim = "The default timeout is 30 seconds";
		expect(repeats(say(claim, "fact", "a.ts"), say(claim, "fact", "b.ts"))).toBe(false);
		expect(repeats(say(claim, "fact", "a.ts"), say(claim))).toBe(true);
		expect(repeats(say("Use jsdom for chat tests", "failed"), say("Use jsdom for chat tests", "howto"))).toBe(
			false,
		);
	});
});

describe("a likely contradiction", () => {
	test.each([
		["The server listens on port 9000", "The server listens on port 8787"],
		["Tests may use the network", "Tests may not use the network"],
		["Sessions are stored in Postgres", "Sessions are stored in Redis"],
	])("%s / %s", (fresh, old) => expect(clashes(say(fresh), say(old))).toBe(true));

	test("advice to do what failed", () => {
		expect(
			clashes(say("Use jsdom for chat tests", "howto"), say("Using jsdom for chat tests", "failed")),
		).toBe(true);
	});

	test.each([
		["The staging server restarts nightly", "The production server restarts nightly"],
		["The router picks a model by cost", "The board shows tasks by column"],
		["Migrations run at start, in order", "Migrations run at start"],
	])("not: %s / %s", (fresh, old) => expect(clashes(say(fresh), say(old))).toBe(false));
});

describe("a claim that can't be kept", () => {
	const ask = (claim: string, more = {}) => problem({ kind: "fact", claim, by, ...more });
	test.each([
		"It crashes when the list is empty",
		"This file holds the settings",
		"They are read at start by the server",
		"The bug is in this function, near the end",
	])("%s: fine once it is tied to code", (claim) => {
		expect(ask(claim)).toMatch(/tie the piece/);
		expect(ask(claim, { ties: ["a.ts"] })).toBeNull();
	});
	test.each([
		"The server should be restarted as discussed",
		"We fixed the login page yesterday",
		"The user asked for a darker theme",
	])("%s: only makes sense in its conversation", (claim) => {
		expect(ask(claim, { ties: ["a.ts"] })).toMatch(/conversation/);
	});
	test.each([
		"The server restarts when it crashes",
		"This project uses tabs for indentation",
		"There is one database per hub",
	])("%s: fine", (claim) => expect(ask(claim)).toBeNull());

	test("lengths, slots and secrets", () => {
		expect(ask("")).toMatch(/empty/);
		expect(ask("Port 8787")).toMatch(/too short/);
		expect(ask(`The ${"long ".repeat(60)} claim`)).toMatch(/240/);
		expect(ask("The server has a port", { why: "x".repeat(2001) })).toMatch(/2000/);
		expect(ask("The server has a port", { slot: "server.port" })).toMatch(/value/);
		expect(ask("The server has a port", { slot: "server port", value: "1" })).toMatch(/dotted/);
		expect(ask(`The key is sk-${"a".repeat(30)} for now`)).toMatch(/where the secret is kept/);
	});
});

test("a claim stays on one line and hides nothing", () => {
	expect(oneLine("one\n- two\u2028three\u202e \u0000four")).toBe("one - two three four");
	expect(tokensIn("abcdefgh")).toBe(2);
	expect(tokensIn("日本語")).toBe(3);
});
