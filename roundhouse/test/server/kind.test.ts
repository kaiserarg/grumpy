import { expect, test } from "vitest";
import { estimate, kindOf } from "../../src/server/router/kind.ts";
import type { Kind, Message } from "../../src/shared/llm.ts";
import { user } from "./helpers.ts";
import { examples, longText, more, unseen } from "./kinds.ts";

const who = { type: "chat", id: "c1" } as const;
const kind = (...messages: Message[]) => kindOf({ model: "auto", messages, who });
const right = (list: [Kind, string][]) =>
	list.filter(([label, text]) => kind(user(text)) === label).length / list.length;

// The first two sets were used to write the rules, so only the third says how good they are: 30 of 42 right.
// These are floors, so that a change that makes the rules worse is noticed.
test("tells the kinds of work apart", () => {
	expect(examples.length + more.length).toBeGreaterThanOrEqual(80);
	expect(right([...examples, ...more])).toBeGreaterThanOrEqual(0.95);
	expect(right(unseen)).toBeGreaterThanOrEqual(0.7);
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
		const started = performance.now();
		kind(user(text));
		kind(user(text.slice(0, 2_900)));
		expect(performance.now() - started, JSON.stringify(piece)).toBeLessThan(50);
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
