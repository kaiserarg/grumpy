import type { Page } from "@playwright/test";
import type { Piece, Stands, State } from "../../src/shared/memory.ts";

/** Answers for the Memory page with as many pieces as asked: some about each file, one in five resting on another. */
export async function many(page: Page, count: number) {
	const parts = ["billing", "search", "accounts", "mail", "export", "queue", "maps"];
	const pieces = Array.from({ length: count }, (_, i): Piece => {
		const rests = i % 5 === 4;
		const n = i % Math.ceil(count / 5);
		return {
			t: "piece",
			id: `p${i}`,
			kind: "fact",
			claim: `Piece ${i} says what the ${parts[n % 7]} code does with row ${n} and why it stays that way.`,
			from: rests ? [`p${i - 1}`] : i % 23 === 7 ? [`p${i - 6}`] : [],
			ties: rests ? [] : [{ path: `src/${parts[n % 7]}/part-${n % 40}.ts`, hash: "x" }],
			by: { agent: "Agent 1", trust: "agent" },
			on: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
			at: "0".repeat(40),
		};
	});
	const state = (i: number, at: string | null): State => {
		if (at && i > count * 0.9) return "elsewhere";
		if (i % 5 === 4) return i % 15 === 14 ? "shaken" : "holds";
		return i % 15 === 13 ? "check" : i % 31 === 5 ? "replaced" : i % 47 === 3 ? "refuted" : "holds";
	};
	await page.route("**/api/memory/timetable/pieces", (route) => route.fulfill({ json: pieces }));
	await page.route("**/api/memory/timetable/stands*", (route) => {
		const at = new URL(route.request().url()).searchParams.get("at");
		const stands: Stands = Object.fromEntries(pieces.map(({ id }, i) => [id, { state: state(i, at) }]));
		return route.fulfill({ json: stands });
	});
	await page.route("**/api/memory/timetable/pieces/p*", (route) => {
		const piece = pieces.find(({ id }) => route.request().url().includes(`/pieces/${id}`))!;
		return route.fulfill({ json: { piece, code: [], history: [], seen: 0 } });
	});
}
