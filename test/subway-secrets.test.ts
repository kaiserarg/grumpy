import { expect, it } from "vite-plus/test";
import type { RoomState } from "../src/game/room.ts";
import type { Id } from "../src/game/types.ts";
import type { RoomView } from "../src/game/view.ts";
import type { InterruptState } from "../src/sets/nyc-subway/interrupt.ts";
import type { MapsState } from "../src/sets/nyc-subway/maps.ts";
import type { TrainsState } from "../src/sets/nyc-subway/trains.ts";
import { Table } from "./helpers.ts";

const set = "nyc-subway";

/** Every key anywhere in a value. */
function keys(value: unknown, out = new Set<string>()): Set<string> {
	if (typeof value === "object" && value !== null) {
		for (const [k, v] of Object.entries(value)) {
			(out.add(k), keys(v, out));
		}
	}
	return out;
}
const idsIn = (value: unknown): Array<string> =>
	JSON.stringify(value).match(/(?<=")p\d+(?=")/g) ?? [];

/** Checks one browser's view against the build spec's "Kept secret" columns. */
function check(s: RoomState, v: RoomView, id: Id | null): void {
	const text = JSON.stringify(v);
	expect(text).not.toContain("secret-key");
	expect(text).not.toMatch(/"(personality|used|plan|key|stock|spare)":/);
	const stage = v.stage as Record<string, any>;
	const has = keys(stage);
	const no = (...list: Array<string>) =>
		list.forEach((k) => expect(has.has(k), `${s.phase.name} sent ${k}`).toBe(false));
	const onlyMe = (value: unknown) => expect(idsIn(value).filter((x) => x !== id)).toEqual([]);
	const step = s.phase.name.split(":")[2];

	if (s.phase.name.startsWith("game:sorry-to-interrupt") && step !== "results") {
		const g = s.match!.game as InterruptState;
		no("packer", "forTarget", "best", "tips");
		if (step === "tip" || step === "saleTip") {
			expect(v.locked).toBeNull();
			for (const p of stage["pitches"]) {
				expect(Object.keys(p)).not.toContain("by");
				expect(Object.keys(p)).not.toContain("coins");
			}
		}
		if (step !== "salePitch" && step !== "saleTip") {
			// A hunter is told who their second box is for.
			onlyMe({ ...stage, extra: null });
		}
		if (step === "pack") {
			for (const x of g.things) {
				if (x.text && x.by !== id) {
					expect(text).not.toContain(x.text);
				}
			}
		}
		for (const p of step === "pitch" ? g.pitches : step === "salePitch" ? g.salePitches : []) {
			if (p.text && p.by !== id) {
				expect(text).not.toContain(p.text);
			}
		}
	}
	if (s.phase.name.startsWith("game:someones-sitting-there")) {
		no("habit", "means", "leaving");
		if (step === "stand") {
			no("left", "sat");
		}
		if (step === "grandma") {
			no("slept", "points", "sleeps", "safe");
		}
	}
	if (s.phase.name.startsWith("game:wrong-train") && step !== "doors") {
		const g = s.match!.game as TrainsState;
		no("leans", "explains", "took", "byConductor");
		for (const r of stage["riders"]) {
			expect(Object.keys(r)).not.toContain("side");
			if (step !== "follow") {
				expect(Object.keys(r)).not.toContain("text");
			}
		}
		for (const [who, r] of Object.entries(g.rides[g.ride].riders)) {
			if (step === "explain" && r.excuse && who !== id) {
				expect(text).not.toContain(JSON.stringify(r.excuse));
			}
		}
		const peek = g.peeks[id ?? ""];
		expect(stage["peek"] === null).toBe(peek?.ride !== g.ride);
	}
	if (s.phase.name.startsWith("game:not-to-scale") && step !== "reveal" && step !== "try") {
		const g = s.match!.game as MapsState;
		onlyMe({ ...stage, totals: null });
		no("artist", "fakers", "fakes", "picks", "real", "by");
		for (const m of g.maps) {
			if (step === "draw" && m.artist !== id) {
				expect(text).not.toContain(JSON.stringify(m.title));
				if (m.lines.length > 0) {
					expect(text).not.toContain(JSON.stringify(m.lines));
				}
			}
			if (step === "rename") {
				expect(text).not.toContain(JSON.stringify(m.title));
			}
		}
		if (step === "read") {
			expect(v.locked).toBeNull();
			const titles = (stage["titles"] as Array<{ text: string }>).map((x) => x.text);
			expect(new Set(titles).size).toBe(4);
			expect(titles.every((x) => x === x.toUpperCase() && !x.endsWith("."))).toBe(true);
		}
	}
	if (s.phase.name === "race:question") {
		expect(stage["question"]).not.toHaveProperty("answer");
	}
}

for (const [n, seed] of [
	[2, 6],
	[3, 5],
	[4, 1],
	[6, 3],
	[8, 4],
] as const) {
	it(`never sends a browser anything it should not know yet, with ${n} people`, () => {
		const t = new Table(n, seed, { set });
		const phases = new Set<string>();
		t.onView = (v, id) => {
			phases.add(t.s.phase.name);
			check(t.s, v, id);
		};
		t.start();
		t.play(undefined, 0.5);
		const games = [...phases].filter((p) => p.startsWith("game:"));
		expect(games).toHaveLength(n === 2 ? 13 : 19);
	});
}
