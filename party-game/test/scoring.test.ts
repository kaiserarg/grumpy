import { describe, expect, it } from "vite-plus/test";
import { isRude } from "../src/game/filter.ts";
import { climb, isDoubleRide, openDoors, pairUp, placesWithDoorman } from "../src/game/match.ts";
import {
	answer,
	moveAll,
	nextQuestion,
	raceOver,
	startRace,
	startSteps,
	winner,
} from "../src/game/race.ts";
import type { GameContext, Hunt, Id, Question, Ride } from "../src/game/types.ts";
import { places } from "../src/game/util.ts";
import { notes } from "../src/sets/nyc-apartment/notes.ts";
import { dealKinds, packages } from "../src/sets/nyc-apartment/packages.ts";
import { inkUsed, makeLineup, pets, readStrokes } from "../src/sets/nyc-apartment/pets.ts";
import { shower } from "../src/sets/nyc-apartment/shower.ts";
import type { ShowerState } from "../src/sets/nyc-apartment/shower.ts";
import { seeded } from "./helpers.ts";

const nobody = () => false;
const names = (n: number): Array<Id> => ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, n);

function context(n: number, o: Partial<GameContext> = {}): GameContext {
	return {
		now: 0,
		random: seeded(n),
		players: names(n),
		hunts: [],
		rule: null,
		prefix: "0:",
		isDoorman: nobody,
		isBot: nobody,
		covered: nobody,
		ms: (s) => s * 1000,
		text: (v) => ({ ok: true, text: String(v) }),
		...o,
	};
}

describe("climbing", () => {
	it("shares the better place on a tie and skips the next", () => {
		expect(places({ a: 9, b: 9, c: 5, d: 1 })).toEqual({ a: 1, b: 1, c: 3, d: 4 });
	});
	it("climbs 8, 6, 5, 4, 3, then 2", () => {
		const levels = Object.fromEntries(names(8).map((id) => [id, 0]));
		const place = Object.fromEntries(names(8).map((id, i) => [id, i + 1]));
		climb(levels, place, [], nobody);
		expect(Object.values(levels)).toEqual([8, 6, 5, 4, 3, 2, 2, 2]);
	});
	it("puts the doorman last whatever he scored", () => {
		expect(placesWithDoorman({ a: 99, b: 1, c: 0, d: -4 }, (id) => id === "a")).toEqual({
			a: 4,
			b: 1,
			c: 2,
			d: 3,
		});
	});
	it("pays a hunt only for finishing above, after everyone has climbed", () => {
		const hunt: Array<Hunt> = [{ hunter: "a", target: "b" }];
		const won = { a: 0, b: 10 };
		climb(won, { a: 1, b: 2 }, hunt, nobody);
		expect(won).toEqual({ a: 11, b: 13 });
		const tied = { a: 0, b: 10 };
		climb(tied, { a: 1, b: 1 }, hunt, nobody);
		expect(tied).toEqual({ a: 8, b: 18 });
		// Someone on the bottom still has the floors they just climbed.
		const poor = { a: 0, b: 0 };
		climb(poor, { a: 1, b: 6 }, hunt, nobody);
		expect(poor).toEqual({ a: 10, b: 0 });
	});
	it("drops a hunt when either side is the doorman", () => {
		const levels = { a: 0, b: 10 };
		climb(levels, { a: 1, b: 2 }, [{ hunter: "a", target: "b" }], (id) => id === "b");
		expect(levels).toEqual({ a: 8, b: 16 });
	});
});

describe("the elevator", () => {
	const ride = (a: Id, b: Id | null, choices: Ride["choices"] = {}): Ride => ({
		n: 0,
		a,
		b,
		choices,
		lines: {},
		gains: {},
		stake: 2,
		open: false,
	});
	const cases: Array<[Ride["choices"], Record<Id, number>, Hunt[]]> = [
		[{ a: "hold", b: "hold" }, { a: 2, b: 2 }, []],
		[{ a: "close", b: "hold" }, { a: 4, b: 0 }, [{ hunter: "b", target: "a" }]],
		[{ a: "close", b: "close" }, { a: 0, b: 0 }, []],
		[{}, { a: 2, b: 2 }, []],
	];
	for (const times of [1, 2]) {
		it(`pays every outcome${times === 2 ? ", doubled on the last ride" : ""}`, () => {
			for (const [choices, gains, hunts] of cases) {
				const r = ride("a", "b", choices);
				expect(openDoors([r], times, nobody)).toEqual(hunts);
				expect(r.gains).toEqual(
					Object.fromEntries(Object.entries(gains).map(([k, v]) => [k, v * times])),
				);
			}
			const alone = ride("a", null);
			openDoors([alone], times, nobody);
			expect(alone.gains).toEqual({ a: 2 * times });
		});
	}
	it("gives 2 and no hunt for closing on the doorman, who always holds", () => {
		const r = ride("a", "b", { a: "close", b: "close" });
		expect(openDoors([r], 1, (id) => id === "b")).toEqual([]);
		expect(r.gains).toEqual({ a: 2, b: 0 });
	});
	it("doubles the last ride, and the first under that house rule", () => {
		expect(isDoubleRide(3, true, null)).toBe(true);
		expect(isDoubleRide(0, false, null)).toBe(false);
		expect(isDoubleRide(0, false, "firstRideDouble")).toBe(true);
	});
	it("sends the lowest player who hasn't been alone, and never repeats a pair when it can help it", () => {
		const env = { now: 0, random: seeded(3) };
		const levels = { a: 9, b: 1, c: 5, d: 3, e: 7 };
		const past: Array<Ride> = [];
		const alone: Array<Id> = [];
		for (let n = 0; n < 4; n++) {
			const rides = pairUp(env, names(5), levels, past, n, 2, nobody);
			alone.push(rides.find((r) => r.b === null)!.a);
			past.push(...rides);
		}
		expect(alone).toEqual(["b", "d", "c", "e"]);
		const pairs = past.filter((r) => r.b).map((r) => [r.a, r.b].sort().join(""));
		expect(new Set(pairs).size).toBe(pairs.length);
	});
});

describe("Per My Last Note", () => {
	it("gives 1 per vote on a fight and 2 per pick, and nothing to the doorman's lines", () => {
		const ctx = context(4);
		const s = notes.start(ctx);
		s.fights = [
			{
				problem: "",
				author: "a",
				replier: "b",
				note: "x",
				reply: "y",
				noteByDoorman: false,
				replyByDoorman: false,
				votes: { c: "note", d: "reply" },
			},
			{
				problem: "",
				author: "c",
				replier: "d",
				note: "x",
				reply: "y",
				noteByDoorman: true,
				replyByDoorman: false,
				votes: { a: "note", b: "note" },
			},
		];
		s.replies = [
			{ by: "a", text: "z", byDoorman: false },
			{ by: "b", text: "z", byDoorman: true },
		];
		s.picks = { c: [0], d: [0], a: [1] };
		expect(notes.scores(ctx, s)).toEqual({ a: 1 + 4, b: 1, c: 0, d: 0 });
	});
	it("hands the hunter their target's note, and nobody their own", () => {
		for (let seed = 0; seed < 50; seed++) {
			const ctx = context(6, {
				random: seeded(seed),
				hunts: [
					{ hunter: "a", target: "b" },
					{ hunter: "c", target: "d" },
				],
			});
			const s = notes.start(ctx);
			notes.advance(ctx, s);
			notes.advance(ctx, s);
			expect(s.fights.find((f) => f.author === "b")!.replier).toBe("a");
			expect(s.fights.find((f) => f.author === "d")!.replier).toBe("c");
			expect(s.fights.every((f) => f.author !== f.replier)).toBe(true);
			expect(new Set(s.fights.map((f) => f.replier)).size).toBe(6);
		}
	});
	it("puts fights up two at a time from six players, with an odd one alone", () => {
		for (const [n, sizes] of [
			[5, [1, 1, 1, 1, 1]],
			[6, [2, 2, 2]],
			[7, [2, 2, 2, 1]],
		] as const) {
			const ctx = context(n);
			const s = notes.start(ctx);
			notes.advance(ctx, s);
			notes.advance(ctx, s);
			expect(s.batches.map((b) => b.length)).toEqual(sizes);
		}
	});
	it("gives nothing for a doorman's line in a fight nobody can judge", () => {
		const ctx = context(4);
		const s = notes.start(ctx);
		s.fights = [
			{ ...s.fights[0], author: "a", replier: "b", replyByDoorman: true, unjudged: true },
		];
		expect(notes.scores(ctx, s)).toEqual({ a: 1, b: 0, c: 0, d: 0 });
	});
	it("blocks votes on your own fight and picks of your own reply", () => {
		const ctx = context(4);
		const s = notes.start(ctx);
		notes.advance(ctx, s);
		notes.advance(ctx, s);
		notes.advance(ctx, s);
		const f = s.fights[0];
		expect(notes.act(ctx, s, f.author, { do: "vote", fight: 0, side: "note" })).toBeTruthy();
		expect(notes.act(ctx, s, f.replier, { do: "vote", fight: 0, side: "reply" })).toBeTruthy();
		s.step = "pick";
		s.replies = [{ by: "a", text: "z", byDoorman: false }];
		expect(notes.act(ctx, s, "a", { do: "pick", picks: [0] })).toBeTruthy();
		expect(notes.act(ctx, s, "b", { do: "pick", picks: [0, 0] })).toBeTruthy();
		expect(notes.act(ctx, s, "b", { do: "pick", picks: [0] })).toBeNull();
	});
});

/** Opens shower number `index` with a known tank. */
function running(ctx: GameContext, index: number, tank: number): ShowerState {
	const s = shower.start(ctx);
	s.index = index - 1;
	shower.advance(ctx, s);
	for (const id of ctx.players) {
		shower.act(ctx, s, id, { do: "hold" });
	}
	shower.advance(ctx, s);
	Object.assign(s, { tank, knockAt: 0.3, startedAt: ctx.now });
	return s;
}
const at = (ctx: GameContext, now: number) => (ctx.now = now);

describe("No Hot Water", () => {
	it("pays a point a second, 3 for the last one out dry, and ices the rest", () => {
		const ctx = context(4);
		const s = running(ctx, 1, 10_000);
		(at(ctx, 4000), shower.act(ctx, s, "a", { do: "release", at: 4000 }));
		(at(ctx, 6540), shower.act(ctx, s, "b", { do: "release", at: 6540 }));
		at(ctx, 10_150);
		expect(shower.onEvent!(ctx, s)).toBe(true);
		shower.advance(ctx, s);
		expect(s.totals).toEqual({ a: 4, b: 9.5, c: 0, d: 0 });
		expect(s.rows["c"]).toMatchObject({ iced: true, lost: 10 });
	});
	it("doubles round 2 including the bonus, and the practice counts for nothing", () => {
		for (const [index, expected] of [
			[0, 0],
			[1, 8],
			[4, 8],
			[5, 16],
			[8, 16],
		] as const) {
			const ctx = context(4);
			const s = running(ctx, index, 10_000);
			(at(ctx, 5000), shower.act(ctx, s, "a", { do: "release" }));
			(at(ctx, 10_150), shower.advance(ctx, s));
			expect(s.totals["a"]).toBe(expected);
		}
	});
	it("shares the bonus within a tenth of a second", () => {
		const ctx = context(4);
		const s = running(ctx, 1, 10_000);
		(at(ctx, 5000), shower.act(ctx, s, "a", { do: "release" }));
		(at(ctx, 5100), shower.act(ctx, s, "b", { do: "release" }));
		(at(ctx, 10_150), shower.advance(ctx, s));
		expect(s.totals).toMatchObject({ a: 8, b: 8.1 });
	});
	it("trusts a late browser by up to 150 ms and no more", () => {
		const ctx = context(4);
		const s = running(ctx, 1, 10_000);
		at(ctx, 10_100);
		shower.act(ctx, s, "a", { do: "release", at: 9960 });
		shower.act(ctx, s, "b", { do: "release", at: 10_010 });
		expect(s.exits).toEqual({ a: 9960 });
		at(ctx, 10_149);
		expect(shower.onEvent!(ctx, s)).toBe(false);
		at(ctx, 10_160);
		shower.act(ctx, s, "c", { do: "release", at: 2 });
		expect(s.exits).toEqual({ a: 9960 });
	});
	it("drains 15% per flush, takes two at most, and refuses the third for free", () => {
		const ctx = context(5);
		const s = running(ctx, 1, 10_000);
		at(ctx, 1000);
		expect(shower.act(ctx, s, "a", { do: "flush" })).toMatch(/Get out/);
		for (const id of ["a", "b", "c"]) {
			shower.act(ctx, s, id, { do: "release" });
		}
		expect(shower.act(ctx, s, "a", { do: "flush" })).toBeNull();
		expect(shower.act(ctx, s, "b", { do: "flush" })).toBeNull();
		expect(shower.act(ctx, s, "c", { do: "flush" })).toMatch(/pipes/);
		expect(s.flushed["c"]).toBeUndefined();
		at(ctx, 7149);
		shower.act(ctx, s, "d", { do: "release", at: 6999 });
		expect(s.exits["d"]).toBe(6999);
		at(ctx, 7150);
		expect(shower.onEvent!(ctx, s)).toBe(true);
		// Same round: used. Next round: available again.
		s.index = 2;
		s.flushes = [];
		expect(shower.act(ctx, s, "a", { do: "flush" })).toMatch(/already/);
	});
	it("a hunter's first counted flush costs the target 2, never below 0, once a game", () => {
		const ctx = context(4, { hunts: [{ hunter: "a", target: "b" }] });
		const s = running(ctx, 1, 10_000);
		(at(ctx, 1000), shower.act(ctx, s, "b", { do: "release" }));
		(at(ctx, 1200), shower.act(ctx, s, "a", { do: "release" }));
		shower.act(ctx, s, "a", { do: "flush" });
		(at(ctx, 9000), shower.advance(ctx, s));
		expect(s.totals["b"]).toBe(0);
		expect(s.huntUsed).toEqual(["a"]);
	});
	it("keeps knocks and tanks in the agreed ranges", () => {
		let early = 0;
		const total = 4000;
		const ctx = context(4);
		for (let i = 0; i < total; i++) {
			const s = shower.start(ctx);
			shower.advance(ctx, s);
			shower.advance(ctx, s);
			expect(s.tank).toBeGreaterThanOrEqual(3000);
			expect(s.tank).toBeLessThanOrEqual(14_000);
			expect(s.knockAt).toBeGreaterThanOrEqual(s.early ? 0.5 : 0.15);
			expect(s.knockAt).toBeLessThanOrEqual(s.early ? 0.9 : 0.5);
			early += Number(s.early);
		}
		expect(early / total).toBeCloseTo(0.35, 1);
	});
});

describe("Not My Package", () => {
	it("deals both kinds to everyone and mixes every delivery", () => {
		for (let seed = 0; seed < 200; seed++) {
			const n = 4 + (seed % 5);
			const kinds = dealKinds({ now: 0, random: seeded(seed) }, names(n));
			const good = names(n).map((id) => kinds[id].filter(Boolean).length);
			expect(good.every((g) => g === 1 || g === 2)).toBe(true);
			expect(Math.abs(good.filter((g) => g === 2).length - n / 2)).toBeLessThanOrEqual(0.5);
			for (let r = 0; r < 3; r++) {
				const c = names(n).filter((id) => kinds[id][r]).length;
				expect(Math.abs(c - n / 2)).toBeLessThanOrEqual(0.5);
			}
		}
	});
	it("never repeats a clue in a delivery or an item in a match", () => {
		for (let seed = 0; seed < 50; seed++) {
			const s = packages.start(context(8, { random: seeded(seed) }));
			for (const d of s.deliveries) {
				expect(new Set(d.map((b) => b.clue)).size).toBe(8);
			}
			expect(new Set(s.deliveries.flat().map((b) => b.item)).size).toBe(24);
		}
	});
	const box = (owner: Id, good: boolean) => ({
		owner,
		good,
		clue: "",
		item: owner,
		label: null,
		byDoorman: false,
	});
	it("pays untouched, shared and nasty packages, and doubles the last delivery", () => {
		for (const [round, times] of [
			[0, 1],
			[2, 2],
		] as const) {
			const ctx = context(7);
			const s = packages.start(ctx);
			s.round = round;
			s.step = "steal";
			s.deliveries[round] = [
				box("a", true),
				box("b", true),
				box("c", false),
				box("d", true),
				box("e", true),
				box("f", true),
				box("g", true),
			];
			// Four people take b's, two take c's nasty one, one takes d's.
			s.hands[round] = { a: 1, c: 1, d: 1, e: 1, b: 2, f: 2, g: 3 };
			packages.advance(ctx, s);
			const x = (n: number) => n * times;
			expect(s.totals).toEqual({
				a: x(6 + 1.5),
				b: x(-2),
				c: x(4 + 1.5),
				d: x(1.5),
				e: x(6 + 1.5),
				f: x(6 - 2),
				g: x(6 + 6),
			});
		}
	});
	it("gives a random package to anyone who didn't choose, never their own", () => {
		for (let seed = 0; seed < 40; seed++) {
			const ctx = context(4, { random: seeded(seed) });
			const s = packages.start(ctx);
			for (let i = 0; i < 4; i++) {
				packages.advance(ctx, s);
			}
			for (const [id, i] of Object.entries(s.hands[0])) {
				expect(s.deliveries[0][i].owner).not.toBe(id);
			}
			expect(Object.keys(s.hands[0])).toHaveLength(4);
		}
	});
	it("tells a hunter good or nasty once, and nothing more", () => {
		const ctx = context(4, { hunts: [{ hunter: "a", target: "b" }] });
		const s = packages.start(ctx);
		for (let i = 0; i < 3; i++) {
			packages.advance(ctx, s);
		}
		expect(packages.act(ctx, s, "c", { do: "peek" })).toBeTruthy();
		expect(packages.act(ctx, s, "a", { do: "peek" })).toBeNull();
		expect(packages.act(ctx, s, "a", { do: "peek" })).toMatch(/already/);
		expect(Object.keys(packages.view(ctx, s, "a")["peek"] as object)).toEqual(["box", "good"]);
	});
});

describe("Lost Cat", () => {
	const diff = (a: Array<number>, b: Array<number>) => a.filter((v, i) => v !== b[i]).length;
	it("builds six different pets with a decoy that's 2 features off", () => {
		const env = { now: 0, random: seeded(1) };
		for (let i = 0; i < 300; i++) {
			const real = Array.from({ length: 6 }, () => Math.floor(env.random() * 5));
			const { decoy, lineup } = makeLineup(env, real);
			expect(diff(real, decoy)).toBe(2);
			expect(new Set(lineup.map(String)).size).toBe(6);
			for (const p of lineup) {
				expect([0, 2, 3, 4]).toContain(diff(real, p));
			}
		}
	});
	const finding = (o: Partial<GameContext> = {}) => {
		const ctx = context(6, o);
		const s = pets.start(ctx);
		for (let i = 0; i < 4; i++) {
			pets.advance(ctx, s);
		}
		const p = s.posters[0];
		const index = (pet: Array<number>) => p.lineup.findIndex((x) => String(x) === String(pet));
		const voters = ctx.players.filter((id) => id !== p.artist && id !== p.vandal);
		const other = p.lineup.findIndex((x) => ![String(p.real), String(p.decoy)].includes(String(x)));
		pets.act(ctx, s, voters[0], { do: "pick", pet: index(p.real) });
		pets.act(ctx, s, voters[1], { do: "pick", pet: index(p.decoy) });
		pets.act(ctx, s, voters[2], { do: "pick", pet: other });
		expect(pets.act(ctx, s, p.artist, { do: "pick", pet: 0 })).toBeTruthy();
		expect(pets.act(ctx, s, p.vandal!, { do: "pick", pet: 0 })).toBeTruthy();
		pets.advance(ctx, s);
		pets.advance(ctx, s);
		return {
			finder: s.totals[voters[0]],
			artist: s.totals[p.artist],
			vandal: s.totals[p.vandal!],
			other: s.totals[voters[2]],
		};
	};
	it("pays right picks to finder and artist, decoy picks to the vandal, others nothing", () => {
		expect(finding()).toEqual({ finder: 1, artist: 1, vandal: 2, other: 0 });
	});
	it("still pays the artist when only the marks are covered", () => {
		expect(finding({ covered: (t) => t.includes("marks") })).toEqual({
			finder: 1,
			artist: 1,
			vandal: 0,
			other: 0,
		});
		expect(finding({ covered: (t) => t.includes("poster") })).toEqual({
			finder: 0,
			artist: 0,
			vandal: 0,
			other: 0,
		});
	});
	it("plays two rounds up to 5 players and one from 6", () => {
		expect(pets.start(context(5)).rounds).toBe(2);
		expect(pets.start(context(6)).rounds).toBe(1);
	});
	it("gives every hunter their target's poster", () => {
		for (let seed = 0; seed < 50; seed++) {
			const ctx = context(5, { random: seeded(seed), hunts: [{ hunter: "a", target: "b" }] });
			const s = pets.start(ctx);
			for (let i = 0; i < 3; i++) {
				pets.advance(ctx, s);
			}
			expect(s.posters.find((p) => p.artist === "b")!.vandal).toBe("a");
			expect(s.posters.every((p) => p.vandal && p.vandal !== p.artist)).toBe(true);
		}
	});
	it("stops the vandal at 15% of the poster", () => {
		const across = { c: 0, b: 1, p: [0, 0, 800, 0] };
		expect(inkUsed([across])).toBe(24_900);
		const ctx = context(4);
		const s = pets.start(ctx);
		for (let i = 0; i < 3; i++) {
			pets.advance(ctx, s);
		}
		const v = s.posters[0].vandal!;
		expect(pets.act(ctx, s, v, { do: "draft", strokes: Array(4).fill(across) })).toBeNull();
		expect(pets.act(ctx, s, v, { do: "draft", strokes: Array(5).fill(across) })).toMatch(/ink/);
	});
	it("refuses broken drawings", () => {
		expect(readStrokes([{ c: 0, b: 0, p: [1, 2, 3, 4] }], 3)).toHaveLength(1);
		for (const bad of [
			null,
			[null],
			[{}],
			[{ c: 3, b: 0, p: [1, 2] }],
			[{ c: 0, b: 0, p: [1] }],
			[{ c: 0, b: 0, p: [1, 9999] }],
			[{ c: 0, b: 0, p: [0.5, 1] }],
			Array(500).fill({ c: 0, b: 0, p: [1, 2] }),
		]) {
			expect(readStrokes(bad, 3)).toBeNull();
		}
	});
});

describe("Roof Rush", () => {
	const q = (about: Id, n = 0): Question => ({
		kind: "x",
		text: `${about}${n}`,
		about,
		answer: 0,
		options: [{ text: "yes" }, { text: "no" }],
	});
	const race = (about: Id, shoves: Array<Hunt> = []) => {
		const r = startRace({ a: 0, b: 0, c: 0, d: 0 }, names(4), [q(about)], shoves);
		nextQuestion({ now: 0, random: seeded(1) }, r, () => true);
		return r;
	};
	it("starts the leader on 5 and drops a step per 8 floors, rounded up, to 0", () => {
		expect(startSteps({ a: 40, b: 39, c: 32, d: 31, e: 0 }, names(5))).toEqual({
			a: 5,
			b: 4,
			c: 4,
			d: 3,
			e: 0,
		});
	});
	it("walks 1, runs 2, falls 2, and stands still without an answer", () => {
		const r = race("d");
		answer(r, "a", { pick: 0, run: false });
		answer(r, "b", { pick: 0, run: true });
		answer(r, "c", { pick: 1, run: true });
		moveAll(r, names(4));
		expect(r.steps).toEqual({ a: 6, b: 7, c: 3, d: 5 });
	});
	it("treats an answer without walk or run as a walk, and never goes below 0", () => {
		const r = race("d");
		r.steps["c"] = 1;
		answer(r, "a", { pick: 0 });
		answer(r, "b", { pick: 1 });
		answer(r, "c", { pick: 1, run: true });
		moveAll(r, names(4));
		expect(r.steps).toEqual({ a: 6, b: 5, c: 0, d: 5 });
	});
	it("pays the subject 2 for calling whether more than half get it", () => {
		for (const [right, bet, steps] of [
			[2, true, 7],
			[2, false, 5],
			[1, true, 5],
			[1, false, 7],
		] as const) {
			const r = race("d");
			["a", "b", "c"].forEach((id, i) => answer(r, id, { pick: i < right ? 0 : 1, run: false }));
			expect(answer(r, "d", { pick: 0 })).toBeTruthy();
			answer(r, "d", { bet });
			moveAll(r, names(4));
			expect(r.steps["d"]).toBe(steps);
		}
	});
	it("shoves the betrayer on question 1 if their victim gets it, or wins the bet", () => {
		const shove = [{ hunter: "a", target: "b" }];
		const right = race("d", shove);
		answer(right, "a", { pick: 0, run: false });
		moveAll(right, names(4));
		expect(right.steps["b"]).toBe(4);
		const wrong = race("d", shove);
		answer(wrong, "a", { pick: 1, run: false });
		moveAll(wrong, names(4));
		expect(wrong.steps["b"]).toBe(5);
		const bet = race("a", shove);
		answer(bet, "a", { bet: false });
		moveAll(bet, names(4));
		expect(bet.steps["b"]).toBe(4);
		const later = race("d", shove);
		later.number = 2;
		answer(later, "a", { pick: 0, run: false });
		moveAll(later, names(4));
		expect(later.steps["b"]).toBe(5);
	});
	it("asks about everyone once before anyone twice", () => {
		const r = startRace(
			{ a: 0, b: 0, c: 0 },
			names(3),
			names(3).flatMap((id) => [q(id, 1), q(id, 2), q(id, 3)]),
			[],
		);
		const order: Array<Id> = [];
		while (nextQuestion({ now: 0, random: seeded(order.length) }, r, () => true)) {
			order.push(r.question!.about);
		}
		expect(order).toHaveLength(9);
		for (let i = 0; i < 9; i += 3) {
			expect(new Set(order.slice(i, i + 3)).size).toBe(3);
		}
	});
	it("ends on step 12 or after 14 questions, with ties going to floors", () => {
		const r = race("d");
		expect(raceOver(r, names(4))).toBe(false);
		r.number = 14;
		expect(raceOver(r, names(4))).toBe(true);
		r.number = 1;
		r.steps["a"] = r.steps["b"] = 12;
		expect(raceOver(r, names(4))).toBe(true);
		expect(winner({ now: 0, random: seeded(1) }, names(4), r.steps, { a: 1, b: 2, c: 99 })).toBe(
			"b",
		);
	});
});

describe("the word filter", () => {
	it("catches spacing and number tricks", () => {
		for (const bad of ["fuck", "f u c k", "f.u.c.k", "fuuuck", "sh1t", "$hit"]) {
			expect(isRude(bad, "strict"), bad).toBe(true);
		}
	});
	it("lets ordinary sentences through", () => {
		for (const fine of [
			"Please pass hits of soup",
			"Scunthorpe classic assassin",
			"I am a title in the class",
			"My grass is a mess, I assume",
			"To the tuba player in 4B: my baby is 34",
			"I a m tired",
			"cocktail and peacock",
			"he asked me for lessons",
		]) {
			expect(isRude(fine, "strict"), fine).toBe(false);
		}
	});
	it("only blocks slurs between friends", () => {
		expect(isRude("this is bullshit", "slurs")).toBe(false);
		expect(isRude("retard", "slurs")).toBe(true);
	});
});
