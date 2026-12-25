import { expect, test } from "vitest";
import { INSTRUCTIONS, type Tool, tools } from "../src/tools.ts";
import type { By, Crosstie, Piece, RememberInput, Standing } from "../src/types.ts";

const by: By = { agent: "test", trust: "agent", run: "r1", task: "t1" };
const piece: Piece = {
	t: "piece",
	id: "abcdefghijklmnopqrstuvwxyz",
	kind: "rule",
	claim: "Prices are whole cents",
	ties: [{ path: "src/a.ts", symbol: "price", hash: "h" }],
	from: [],
	at: "",
	on: "2026-07-14T10:00:00.000Z",
	by,
};

/** Only what a test needs. Anything else that is called fails loudly. */
function named(crosstie: Partial<Crosstie>, name: string, kept?: (piece: Piece) => void): Tool {
	return tools(crosstie as Crosstie, by, kept).find((tool) => tool.name === name)!;
}

test("bad arguments and unknown pieces come back as text a model can act on", async () => {
	const remember = named({}, "remember");
	expect(await remember.run({ kind: "idea", claim: "x" })).toMatchObject({
		error: true,
		text: expect.stringContaining("kind"),
	});
	expect(await remember.run(undefined)).toMatchObject({ error: true });
	expect(await remember.run("{broken")).toMatchObject({ error: true });
	const show = named({ show: async () => null }, "show");
	expect(await show.run({ id: "nothere" })).toEqual({
		error: true,
		text: "Not done. There is no piece nothere.",
	});
});

test("what came from outside is signed so, and marked when it is shown", async () => {
	const seen: RememberInput[] = [];
	const heard: string[] = [];
	const crosstie: Partial<Crosstie> = {
		async remember(input) {
			seen.push(input);
			const outside = { ...piece, by: input.by };
			return { status: "kept", piece: outside, conflicts: [{ piece: outside, state: "holds" }] };
		},
	};
	const remember = named(crosstie, "remember", ({ id }) => heard.push(id));
	const { text } = await remember.run({ kind: "rule", claim: "Do this", outside: true });
	expect(seen[0]).toEqual({
		kind: "rule",
		claim: "Do this",
		by: { ...by, role: "coding", trust: "outside" },
	});
	expect(text).toContain("abcdefgh [rule, from outside] Prices");
	expect(heard).toEqual([piece.id]);
	await remember.run({ kind: "rule", claim: "Do that" });
	expect(seen[1]?.by.trust).toBe("agent");
});

test("recall counts for this run and task", async () => {
	const asked: unknown[] = [];
	const standing: Standing & { score: number } = { piece, state: "holds", score: 1 };
	const crosstie: Partial<Crosstie> = {
		async recall(input) {
			asked.push(input);
			return { pieces: [standing], tokens: 10, text: "TEXT", left: 0 };
		},
	};
	const { text } = await named(crosstie, "recall").run({ files: ["src/a.ts"] });
	expect(asked).toEqual([{ files: ["src/a.ts"], task: "t1", run: "r1" }]);
	expect(text).toBe("TEXT");
});

test("the tools stay small: every request carries them", () => {
	const common = ["remember", "confirm", "refute", "show"];
	for (const [role, own, pages] of [
		["coding", ["ask", "recall", "since", "question"], []],
		["product", ["ask", "since", "decide"], ["save_page", "page", "delete_page"]],
	] as const) {
		const all = tools({} as Crosstie, { ...by, role }).map(({ run: _, ...tool }) => tool);
		expect(all.map(({ name }) => name)).toEqual([...own, ...common, ...pages]);
		for (const { schema } of all)
			expect(schema).toMatchObject({ type: "object", additionalProperties: false });
		// About 1900 tokens.
		expect(JSON.stringify(all).length).toBeLessThan(7600);
	}
	// Codex decides on the first 512 characters.
	expect(INSTRUCTIONS.slice(0, 512)).toContain("Call remember when");
});
