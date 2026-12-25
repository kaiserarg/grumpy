import { expect, test } from "vitest";
import type { Plan } from "../../src/gate/messages";
import { hasUnseen, reveal } from "../../src/web/components/gate/plan/exact";
import { gapsIn } from "../../src/web/components/gate/plan/gaps";
import { diffLines, fold } from "../../src/web/components/gate/plan/lines";

const side = (lines: ReturnType<typeof diffLines>, without: string) =>
	lines
		.filter((line) => line.type !== without)
		.map((line) => line.text)
		.join("");

const random = (seed: number) => () => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed / 2147483648;
};

test("a comparison always holds exactly both files", () => {
	const next = random(7);
	for (let round = 0; round < 2000; round++) {
		const make = () =>
			Array.from({ length: Math.floor(next() * 12) }, () => "abc"[Math.floor(next() * 3)]).join(
				next() < 0.9 ? "\n" : "\r\n",
			) + (next() < 0.5 ? "\n" : "");
		const before = make();
		const after = make();
		const lines = diffLines(before, after);
		expect(side(lines, "added")).toBe(before);
		expect(side(lines, "removed")).toBe(after);
		expect(
			fold(lines)
				.flatMap((block) => block.lines)
				.map((line) => line.text),
		).toEqual(lines.map((line) => line.text));
	}
});

test("a comparison is as short as it can be", () => {
	const types = (a: string, b: string) =>
		diffLines(a, b)
			.map((line) => line.type[0])
			.join("");
	expect(types("a\nb\nc\n", "a\nx\nc\n")).toBe("sras");
	expect(types("", "a\nb\n")).toBe("aa");
	expect(types("a\n", "")).toBe("r");
	expect(types("a\nb\nc\nd\n", "b\nc\nd\ne\n")).toBe("rsssa");
	// Only the last line break differs.
	expect(types("a", "a\n")).toBe("ra");
});

test("what differs within a line is marked, without cutting a character in half", () => {
	const [removed, added] = diffLines("port = 8080\n", "port = 8443\n");
	expect(removed?.text.slice(...(removed.changed as [number, number]))).toBe("080");
	expect(added?.text.slice(...(added.changed as [number, number]))).toBe("443");
	const [smile] = diffLines("a long line 😀\n", "a long line 😁\n");
	expect(smile?.text.slice(...(smile.changed as [number, number]))).toBe("😀");
});

test("two large files with nothing in common are compared quickly", () => {
	const make = (word: string) => Array.from({ length: 20_000 }, (_, n) => `${word}${n}\n`).join("");
	const started = performance.now();
	expect(diffLines(make("a"), make("b"))).toHaveLength(40_000);
	expect(performance.now() - started).toBeLessThan(5000);
});

test("only changes stay in view, and folded lines are counted", () => {
	const before = Array.from({ length: 100 }, (_, n) => `${n}\n`).join("");
	const blocks = fold(diffLines(before, before.replace("50\n", "fifty\n")));
	expect(blocks.map((block) => [block.hidden, block.lines.length])).toEqual([
		[true, 47],
		[false, 8],
		[true, 46],
	]);
});

test("characters that can't be seen are named", () => {
	const shown = (text: string) =>
		reveal(text)
			.map((part) => (part.hidden ? `[${part.text}]` : part.text))
			.join("");
	expect(shown("a\u202eb")).toBe("a[U+202E]b");
	expect(shown("a\u200bb\ufeff")).toBe("a[U+200B]b[U+FEFF]");
	expect(shown("a\u00a0b\r\x1b[31m")).toBe("a[NBSP]b[CR][U+001B][31m");
	expect(shown("a\u{e0041}\u3164\u2800")).toBe("a[U+E0041][U+3164][U+2800]");
	expect(shown("Ünï 漢字 plain")).toBe("Ünï 漢字 plain");
	expect(reveal("a\tb", "\t")).toEqual([{ text: "a\tb", hidden: false }]);
	expect(hasUnseen({ set: { "na\u200bme": "x" } })).toBe(true);
	expect(hasUnseen([{ content: "a\n\tb", more: null, rows: 3 }])).toBe(false);
});

test("changing part of a file only warns of hidden parts that are new", () => {
	const secret = (n: number) => `P=[hidden ${n}: looks like a password]\n`;
	const gaps = (kind: string, before: string, after: string) => {
		const preview = { type: "file", path: "/a", before, after, mode: "0644" };
		return gapsIn({ operation: { kind }, preview, before: "x", after: "y" } as unknown as Plan);
	};
	expect(gaps("file.edit", `a\n${secret(1)}`, `b\n${secret(1)}`)).toEqual([]);
	expect(gaps("file.edit", `a\n${secret(1)}`, `b\n${secret(2)}`)).toHaveLength(1);
	expect(gaps("file.edit", "a\n", secret(1))).toHaveLength(1);
	expect(gaps("undo", secret(1), secret(1))).toHaveLength(1);
});
