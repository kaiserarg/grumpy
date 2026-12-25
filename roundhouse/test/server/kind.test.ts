import { expect, test } from "vitest";
import { examples } from "../../scripts/kinds/read.ts";
import { estimate, guess, kindOf, readKind } from "../../src/server/router/kind.ts";
import type { Message } from "../../src/shared/llm.ts";
import { busy, user } from "./helpers.ts";

const who = { type: "chat", id: "c1" } as const;
const kind = (...messages: Message[]) => kindOf({ model: "auto", messages, who });
const longText = Array.from(
	{ length: 900 },
	(_, line) =>
		`Section ${line}. The committee met on the ${(line % 28) + 1}th and agreed to look at the matter again.`,
).join("\n");

// scripts/kinds.ts wrote the weights from the taught examples. The unseen ones were written after everything else was
// done, and not used: 93 of 100 right, where the rules by hand before them got 75. The floors notice a change for the worse.
test("tells the kinds of work apart", () => {
	const right = (name: "taught" | "unseen") => {
		const all = examples(name);
		return all.filter(({ kind, text }) => guess(text).kind === kind).length / all.length;
	};
	expect(right("unseen")).toBeGreaterThanOrEqual(0.9);
	expect(right("taught")).toBeGreaterThanOrEqual(0.95);
});

test("says what it went by", () => {
	const because = (text: string) => readKind({ model: "auto", messages: [user(text)], who }).because;
	expect(because('Traceback (most recent call last):\n  File "a.py", line 3')).toMatch(
		/^Read as code, from an error message/,
	);
	expect(because("Prove that the square root of 3 is irrational")).toMatch(/a request to work something out/);
});

test("goes by tools, format and length before words", () => {
	const messages = [user("hi")];
	const tools = [{ name: "read", description: "", schema: {} }];
	expect(kindOf({ model: "auto", messages, who, tools })).toBe("agent");
	expect(kindOf({ model: "auto", messages, who, format: { name: "x", schema: {} } })).toBe("extract");
	expect(kind(user(`What did they decide?\n${longText}`))).toBe("long");
	expect(kindOf({ model: "auto", messages: [], who })).toBe("quick");
});

test("a short follow-up is the same work as what it follows", () => {
	const asked = user("Write a Python function that merges two sorted lists");
	const answer: Message = { role: "assistant", content: [{ type: "text", text: "Here it is." }] };
	expect(kind(asked, answer, user("now do the same for three"))).toBe("code");
	expect(kind(asked, answer, user("thanks!"))).toBe("quick");
});

test("hostile text doesn't make the rules slow", () => {
	for (const piece of ["a ", "(", "{ a: ", "SELECT ", "for x in ", "1. ", "a_", "```", "find all ", ": "]) {
		const text = piece.repeat(Math.ceil(200_000 / piece.length));
		const took = busy(() => {
			kind(user(text));
			kind(user(text.slice(0, 2_900)));
		});
		expect(took, JSON.stringify(piece)).toBeLessThan(50);
	}
});

test("estimates tokens on the high side", () => {
	const of = (text: string) => estimate({ messages: [user(text)] });
	// English is about 4 characters a token, Chinese about 1 or less.
	expect(of("word ".repeat(1000))).toBeGreaterThan(1_250);
	expect(of("漢字".repeat(500))).toBeGreaterThan(900);
	const image: Message = {
		role: "user",
		content: [{ type: "image", mime: "image/png", data: "A".repeat(1e6) }],
	};
	expect(estimate({ messages: [image] })).toBeLessThan(2_000);
});
