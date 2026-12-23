import { expect, it } from "vite-plus/test";
import type { RoomState } from "../src/game/room.ts";
import type { Id } from "../src/game/types.ts";
import type { RoomView } from "../src/game/view.ts";
import type { NotesState } from "../src/sets/nyc-apartment/notes.ts";
import type { PackagesState } from "../src/sets/nyc-apartment/packages.ts";
import type { PetsState } from "../src/sets/nyc-apartment/pets.ts";
import { Table } from "./helpers.ts";

/** Every key anywhere in a value. */
function keys(value: unknown, out = new Set<string>()): Set<string> {
	if (Array.isArray(value)) {
		for (const v of value) {
			keys(v, out);
		}
	} else if (typeof value === "object" && value !== null) {
		for (const [k, v] of Object.entries(value)) {
			(out.add(k), keys(v, out));
		}
	}
	return out;
}
/** Every player id anywhere in a value, as a key or a value. */
function idsIn(value: unknown): Set<string> {
	return new Set(JSON.stringify(value).match(/(?<=")p\d+(?=")/g) ?? []);
}

/** Checks one browser's view against the spec's "kept secret" columns. */
function check(s: RoomState, v: RoomView, id: Id | null): void {
	const text = JSON.stringify(v);
	expect(text).not.toContain("secret-key");
	expect(text).not.toMatch(/"(personality|used|plan|key)":/);
	const stage = v.stage as Record<string, any>;
	const own = id === null ? [] : [id];
	const onlyMe = (value: unknown) =>
		expect([...idsIn(value)].filter((x) => !own.includes(x))).toEqual([]);
	const has = keys(stage);
	const no = (...list: Array<string>) =>
		list.forEach((k) => expect(has.has(k), `${s.phase.name} sent ${k}`).toBe(false));
	const [, , step] = s.phase.name.split(":");

	if (s.phase.name.startsWith("game:notes")) {
		const g = s.match!.game as NotesState;
		if (["write", "reply", "vote", "building", "pick"].includes(step)) {
			onlyMe(stage);
			no("author", "replier", "by", "votes");
		}
		const mayRead = (t: string | null, writer: Id, open: boolean) => {
			if (t && !open && writer !== id && t.length > 8) {
				expect(JSON.stringify(stage)).not.toContain(t);
			}
		};
		if (step === "write") {
			for (const f of g.fights) {
				mayRead(f.note, f.author, false);
			}
		}
		if (step === "reply") {
			for (const f of g.fights) {
				mayRead(f.note, f.author, f.replier === id);
				mayRead(f.reply, f.replier, false);
			}
		}
		if (step === "building") {
			for (const r of g.replies) {
				mayRead(r.text, r.by, false);
			}
		}
		if (step === "vote") {
			expect(v.locked).toBeNull();
		}
	}
	if (s.phase.name.startsWith("game:shower") && step === "run") {
		no("tank", "knockAt", "early", "earlyKnock", "by", "hit");
		expect(v.phase.endsAt).toBeNull();
	}
	if (s.phase.name.startsWith("game:shower") && step === "ready") {
		no("tank", "knockAt", "early");
	}
	if (s.phase.name.startsWith("game:packages") && step !== "open") {
		const g = s.match!.game as PackagesState;
		for (const [r, d] of g.deliveries.entries()) {
			if (r < g.round) {
				continue;
			}
			for (const b of d) {
				const mine = b.owner === id && r === g.round;
				if (!mine) {
					expect(text).not.toContain(JSON.stringify(b.item));
				}
				if (!mine && step === "label" && b.label && b.label.length > 8) {
					expect(text).not.toContain(b.label);
				}
			}
		}
		if (stage["boxes"]) {
			for (const b of stage["boxes"]) {
				expect(Object.keys(b)).not.toContain("good");
			}
		}
	}
	if (s.phase.name.startsWith("game:pets") && step !== "reveal") {
		const g = s.match!.game as PetsState;
		no("artist", "vandal", "marks:", "decoyAt");
		onlyMe({ ...stage, totals: null });
		if (step === "find") {
			const p = g.posters[g.poster];
			expect(v.locked).toBeNull();
			if (id !== p.vandal) {
				no("decoy");
			}
			if (id !== p.artist && id !== p.vandal) {
				no("real");
			}
			if (id === p.artist) {
				expect(stage["strokes"]).toEqual(p.drawing);
			} else {
				expect(stage["strokes"]).toEqual([...p.drawing, ...p.marks]);
			}
		} else {
			for (const p of g.posters) {
				if (p.artist === id) {
					expect(stage["job"]?.real).not.toEqual(p.real);
				} else if (p.vandal !== id && p.drawing.length) {
					expect(text).not.toContain(JSON.stringify(p.drawing));
				}
				if (step === "look" && p.artist !== id) {
					expect(stage["pet"] ?? null).not.toEqual(p.real);
				}
			}
		}
	}
	if (s.phase.name === "trust:promise" || s.phase.name === "trust:choice") {
		const ride = s.match!.rides.find((r) => r.n === s.match!.index && (r.a === id || r.b === id));
		no("choices", "gains");
		expect([...idsIn(stage["lines"])].every((x) => x === ride?.a || x === ride?.b)).toBe(true);
		if (stage["choice"] !== null) {
			expect(stage["choice"]).toBe(ride!.choices[id!]);
		}
	}
	if (s.phase.name === "race:question") {
		expect(stage["question"]).not.toHaveProperty("answer");
		no("answers", "moves", "mostRight");
	}
}

const phases = new Set<string>();
for (const [n, seed] of [
	[2, 6],
	[3, 5],
	[4, 1],
	[5, 2],
	[6, 3],
	[8, 4],
] as const) {
	it(`never sends a browser anything it should not know yet, with ${n} people`, () => {
		const t = new Table(n, seed);
		t.onView = (v, id) => {
			phases.add(t.s.phase.name);
			check(t.s, v, id);
		};
		t.start();
		t.play();
	});
}

it("checked every kind of phase", () => {
	// Make sure the check really saw every kind of phase.
	expect([...phases].sort()).toMatchInlineSnapshot(`
		[
		  "board",
		  "climb",
		  "game:notes:building",
		  "game:notes:pick",
		  "game:notes:reply",
		  "game:notes:reveal",
		  "game:notes:vote",
		  "game:notes:voteReveal",
		  "game:notes:write",
		  "game:packages:label",
		  "game:packages:look",
		  "game:packages:open",
		  "game:packages:steal",
		  "game:pets:draw",
		  "game:pets:find",
		  "game:pets:look",
		  "game:pets:reveal",
		  "game:pets:ruin",
		  "game:shower:ready",
		  "game:shower:results",
		  "game:shower:run",
		  "intro",
		  "race:move",
		  "race:places",
		  "race:question",
		  "trust:choice",
		  "trust:promise",
		  "trust:reveal",
		]
	`);
});
