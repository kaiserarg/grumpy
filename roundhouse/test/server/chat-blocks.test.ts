import { expect, test } from "vitest";
import { type Blocks, html, split } from "../../src/web/chat/blocks.ts";
import { byDay, dayOf } from "../../src/web/chat/days.ts";

const page = (blocks: Blocks) => blocks.blocks.map(html).join("");
const once = (text: string) => page(split(text, null, true));

const answer = `# Title

Some **bold** text and \`code\`.
Still the same paragraph.

- one

  more of one
- two
    1. nested
    2. \`\`\`js
       let a = "<b>";
       \`\`\`

- three

| a | b |
|---|--:|
| 1 | 2 |

Setext heading
---

\`\`\`
- not a list

# not a heading
\`\`\`

> quote
goes on

1. first

2. second
`;

test("an answer looks the same however it arrives", () => {
	for (const step of [1, 3, 7, 50]) {
		let blocks: Blocks | null = null;
		for (let end = step; end < answer.length + step; end += step)
			blocks = split(answer.slice(0, end), blocks, false);
		expect(page(blocks!)).toBe(once(answer));
	}
});

test("only the end is read again", () => {
	const long = `${answer}\nEnd of part.\n\n`.repeat(50);
	const before = split(long, null, false);
	const after = split(`${long}And more`, before, false);
	const same = after.blocks.filter((block, i) => block === before.blocks[i]).length;
	expect(same).toBeGreaterThan(before.blocks.length - 6);
});

test("links defined at the end work once it is all there", () => {
	expect(once("See [it][1].\n\n[1]: https://example.com")).toContain('href="https://example.com"');
});

test("nothing in an answer becomes a page's own HTML", () => {
	const bad = once(
		[
			"<script>alert(1)</script>",
			'<img src=x onerror="alert(1)">',
			"a <b onclick=x>b</b>",
			"[x](javascript:alert(1))",
			"![pixel](https://evil.example/p.png)",
			'```"><img src=x>\n</code><script>\n```',
			'[a](https://x.example/"onmouseover="x)',
		].join("\n\n"),
	);
	expect(bad).not.toMatch(/<(script|img|b)\b/);
	expect(bad).not.toContain("javascript:");
	expect(bad).not.toContain('"onmouseover');
	expect(bad).toContain(">Image: pixel</a>");
	expect(once("a<br>b")).toContain("a<br>b");
});

test("days", () => {
	const now = new Date(2026, 2, 11, 0, 30); // a Wednesday, half past midnight
	const at = (...parts: [number, number, number, number]) => new Date(...parts).toISOString();
	expect(dayOf(at(2026, 2, 11, 0), now)).toBe("Today");
	expect(dayOf(at(2026, 2, 10, 23), now)).toBe("Yesterday");
	expect(dayOf(at(2026, 2, 8, 12), now)).toBe("Sunday");
	expect(dayOf(at(2026, 2, 4, 12), now)).toBe("March");
	expect(dayOf(at(2025, 2, 4, 12), now)).toBe("March 2025");
	const list = [at(2026, 2, 11, 0), at(2026, 2, 10, 9), at(2026, 2, 10, 8)].map((updatedAt) => ({
		updatedAt,
	}));
	expect(byDay(list, now).map(([day, those]) => [day, those.length])).toEqual([
		["Today", 1],
		["Yesterday", 2],
	]);
});
