import { describe, expect, it } from "vite-plus/test";
import { isRude } from "../src/game/filter.ts";
import { settings } from "../src/game/settings.ts";
import type { BotMind, GameContext, Hunt, Id, MatchFacts, Moment } from "../src/game/types.ts";
import content from "../src/sets/nyc-subway/content.json" with { type: "json" };
import subway from "../src/sets/nyc-subway/index.ts";
import { interrupt } from "../src/sets/nyc-subway/interrupt.ts";
import type { InterruptState } from "../src/sets/nyc-subway/interrupt.ts";
import { readMap, snap, titleStyle, tooClose } from "../src/sets/nyc-subway/map-rules.ts";
import type { Stop } from "../src/sets/nyc-subway/map-rules.ts";
import { assignFakers, maps } from "../src/sets/nyc-subway/maps.ts";
import type { MapsState } from "../src/sets/nyc-subway/maps.ts";
import { decide, seats } from "../src/sets/nyc-subway/seats.ts";
import type { SeatsState } from "../src/sets/nyc-subway/seats.ts";
import { dealSides, rideScores, trains } from "../src/sets/nyc-subway/trains.ts";
import { seeded } from "./helpers.ts";

const nobody = () => false;
const names = (n: number): Array<Id> => ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, n);
const mind = (): BotMind => ({ personality: "mirror", used: [], plan: null });
const hunt: Array<Hunt> = [{ hunter: "a", target: "b" }];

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

describe("the words", () => {
	it("all fit their limits and pass the word filter", () => {
		const S = settings;
		const long = (list: Array<string>, max: number) => list.filter((t) => [...t].length > max);
		expect(long(content.things, S.interrupt.thingLength)).toEqual([]);
		expect(long(content.bot.pitches_for_anything, S.interrupt.pitchLength)).toEqual([]);
		for (const t of content.trips) {
			expect(t.leans_first.length).toBeGreaterThanOrEqual(5);
			expect(t.leans_second.length).toBeGreaterThanOrEqual(5);
			for (const x of [...t.leans_first, ...t.leans_second]) {
				expect(long([x.explain_first, x.explain_second], S.trains.length)).toEqual([]);
			}
		}
		for (const t of content.map_titles) {
			expect(t.fakes).toHaveLength(3);
			expect(long([t.title, ...t.fakes], S.maps.length)).toEqual([]);
		}
		expect(content.things.length).toBeGreaterThanOrEqual(12);
		expect(content.bot.pitches_for_anything.length).toBeGreaterThanOrEqual(16);
		const typed = [
			...content.things,
			...content.bot.pitches_for_anything,
			...content.map_titles.flatMap((t) => [t.title, ...t.fakes]),
			...content.trips.flatMap((t) =>
				[...t.leans_first, ...t.leans_second].flatMap((x) => [x.explain_first, x.explain_second]),
			),
		];
		expect(typed.filter((t) => isRude(t, "strict"))).toEqual([]);
		expect(isRude("assorted asses", "strict")).toBe(true);
	});
	it("come with bot maps the room accepts, each for a real title", () => {
		for (const m of content.bot.maps) {
			expect(content.map_titles.some((t) => t.title === m.title)).toBe(true);
			const lines = m.lines.map((p, c) => ({ c, p }));
			expect(readMap(lines, settings.maps.lines), m.title).toEqual(lines);
		}
	});
	it("mark which door lines are promises", () => {
		expect(subway.promiseLines).toHaveLength(12);
		expect(subway.promiseLines.filter((l) => l.promise)).toHaveLength(7);
	});
});

describe("Sorry to Interrupt", () => {
	const at = (ctx: GameContext, step: InterruptState["step"]): InterruptState => {
		const s = interrupt.start(ctx);
		while (s.step !== step) {
			interrupt.advance(ctx, s);
		}
		return s;
	};
	const tip = (ctx: GameContext, s: InterruptState, id: Id, coins: Array<number>) =>
		interrupt.act(ctx, s, id, { do: "tip", coins });
	/** Puts every coin on one player's pitch. */
	const allOn = (ctx: GameContext, s: InterruptState, id: Id, to: Id, coins: number) => {
		const list = s.step === "saleTip" ? s.salePitches : s.pitches;
		const show = s.step === "saleTip" ? list.map((_, i) => i) : s.carloads[s.carload];
		return tip(
			ctx,
			s,
			id,
			show.map((i) => (list[i].by === to ? coins : 0)),
		);
	};

	it("gives everyone something someone else packed", () => {
		for (let n = 4; n <= 8; n++) {
			const s = at(context(n), "pitch");
			expect(s.pitches.every((p) => s.things[p.thing].by !== p.by)).toBe(true);
			expect(new Set(s.pitches.map((p) => p.thing)).size).toBe(n);
			expect(s.carloads.map((c) => c.length)).toEqual(
				{ 4: [4], 5: [5], 6: [3, 3], 7: [4, 3], 8: [4, 4] }[n],
			);
		}
	});
	it("pays 1 a coin, 2 in the sale and 2 for packing the best seller", () => {
		const ctx = context(4);
		const s = at(ctx, "tip");
		for (const id of ["b", "c", "d"]) {
			expect(allOn(ctx, s, id, "a", 4)).toBeNull();
		}
		expect(allOn(ctx, s, "a", "b", 4)).toBeNull();
		interrupt.advance(ctx, s);
		const best = s.pitches.find((p) => p.by === "a")!;
		expect(s.best).toBe(best.thing);
		const packer = s.things[best.thing].by;
		const worst = s.pitches.filter((p) => ["c", "d"].includes(p.by)).map((p) => p.thing);
		expect(worst).toContain(s.sale!.thing);
		interrupt.advance(ctx, s);
		for (const id of ["a", "b", "d"]) {
			expect(allOn(ctx, s, id, "c", 2)).toBeNull();
		}
		expect(allOn(ctx, s, "c", "a", 2)).toBeNull();
		interrupt.advance(ctx, s);
		const want: Record<Id, number> = { a: 12 + 4, b: 4, c: 12, d: 0 };
		want[packer] += 2;
		expect(interrupt.scores(ctx, s)).toEqual(want);
	});
	it("refuses tips to yourself, too many coins and odd numbers", () => {
		const ctx = context(4, { isBot: (id) => id === "d" });
		const s = at(ctx, "tip");
		expect(allOn(ctx, s, "a", "a", 1)).toMatch(/yourself/);
		expect(allOn(ctx, s, "a", "b", 5)).not.toBeNull();
		expect(tip(ctx, s, "a", [4, 4, 4, 4])).not.toBeNull();
		expect(tip(ctx, s, "a", [-1, 1, 1, 1])).not.toBeNull();
		expect(tip(ctx, s, "a", [1.5, 0, 0, 0])).not.toBeNull();
		expect(tip(ctx, s, "a", [1])).not.toBeNull();
		expect(allOn(ctx, s, "d", "a", 1)).toMatch(/don't have any/);
	});
	it("scatters unused coins, but bots and the conductor have none", () => {
		const ctx = context(5, { isBot: (id) => id === "d", isDoorman: (id) => id === "e" });
		const s = at(ctx, "tip");
		interrupt.advance(ctx, s);
		const from = (id: Id) => s.pitches.reduce((n, p) => n + (p.tips[id] ?? 0), 0);
		expect(["a", "b", "c", "d", "e"].map(from)).toEqual([5, 5, 5, 0, 0]);
		expect(s.pitches.every((p) => !p.tips[p.by])).toBe(true);
	});
	it("gives 2 sale coins up to five players, then 3", () => {
		for (const [n, coins] of [
			[4, 2],
			[5, 2],
			[6, 3],
			[8, 3],
		]) {
			const ctx = context(n);
			expect(interrupt.view(ctx, at(ctx, "saleTip"), "a")["coins"]).toBe(coins);
		}
	});
	it("lets a hunter pack for their target, without the packer's bonus", () => {
		const ctx = context(4, { hunts: hunt });
		const s = interrupt.start(ctx);
		expect(interrupt.advance(ctx, s)!.seconds).toBe(35);
		expect(interrupt.act(ctx, s, "c", { do: "packFor", text: "x" })).not.toBeNull();
		expect(interrupt.act(ctx, s, "a", { do: "pack", text: "normal" })).toBeNull();
		expect(interrupt.pending(ctx, s).done).not.toContain("a");
		expect(interrupt.act(ctx, s, "a", { do: "packFor", text: "a cursed tuba" })).toBeNull();
		interrupt.advance(ctx, s);
		const p = s.pitches.find((x) => x.by === "b")!;
		expect(s.things[p.thing].text).toBe("a cursed tuba");
		interrupt.advance(ctx, s);
		for (const id of ["a", "c", "d"]) {
			allOn(ctx, s, id, "b", 4);
		}
		interrupt.advance(ctx, s);
		expect(s.best).toBe(p.thing);
		const before = s.pitches.find((x) => x.by === "a")!;
		const coins = Object.values(before.tips).reduce((x, y) => x + y, 0);
		expect(interrupt.scores(ctx, s)["a"]).toBe(coins);
	});
	it("uses the normal thing when the hunter's box is empty", () => {
		const s = at(context(4, { hunts: hunt }), "pitch");
		expect(s.pitches.every((p) => s.things[p.thing].forTarget === null)).toBe(true);
	});
	it("never crowns something the room covered", () => {
		const covered = new Set<string>();
		const ctx = context(4, { covered: (t) => covered.has(t) });
		const s = at(ctx, "tip");
		s.pitches.forEach((p, i) => i > 0 && covered.add(`0:thing:${p.thing}`));
		interrupt.advance(ctx, s);
		expect(s.best).toBe(s.pitches[0].thing);
		expect(s.sale!.thing).toBe(s.pitches[0].thing);
		const t = at(ctx, "tip");
		t.pitches.forEach((_, i) => covered.add(`0:pitch:0:${i}`));
		interrupt.advance(ctx, t);
		expect(t.sale!.thing).toBeNull();
		expect(content.things).toContain(t.sale!.text);
	});
	it("keeps stock lines out of the questions", () => {
		const ctx = context(4);
		const s = at(ctx, "pack");
		interrupt.act(ctx, s, "a", { do: "pack", text: "my own tuba" });
		interrupt.act(ctx, s, "b", { do: "pack", text: s.things.find((t) => t.by === "b")!.stock });
		while (s.step !== "results") {
			interrupt.advance(ctx, s);
		}
		const kinds = interrupt.moments(ctx, s).filter((m) => m.kind !== "clearance");
		expect(kinds).toMatchObject([{ kind: "thing", text: "my own tuba", by: "a" }]);
	});
	it("lets every pitch be read before moving on", () => {
		const ctx = context(4);
		const s = at(ctx, "tip");
		for (const [id, to] of [
			["a", "b"],
			["b", "a"],
			["c", "a"],
			["d", "a"],
		]) {
			allOn(ctx, s, id, to, 4);
		}
		expect(interrupt.pending(ctx, s)).toMatchObject({ early: false, secret: true });
		expect(interrupt.nextEvent!(ctx, s)).toBe(12_000);
		expect(interrupt.onEvent!(ctx, s)).toBe(false);
		expect(interrupt.nextEvent!(ctx, s)).toBeNull();
		expect(interrupt.pending(ctx, s).early).toBe(true);
	});
});

describe("Someone's Sitting There", () => {
	/** A game at Stand, where only the first stranger is about to leave. */
	const standing = (ctx: GameContext, stop = 0): SeatsState => {
		const s = seats.start(ctx);
		seats.advance(ctx, s);
		s.stop = stop;
		s.strangers.forEach((x, i) => (x.leaving = i === 0));
		return s;
	};
	const stand = (ctx: GameContext, s: SeatsState, id: Id, seat: number) =>
		expect(seats.act(ctx, s, id, { do: "stand", seat })).toBeNull();
	const all = (ctx: GameContext, s: SeatsState, a: Record<Id, number>) => {
		for (const [id, seat] of Object.entries(a)) {
			stand(ctx, s, id, seat);
		}
	};

	it("gives 3 to the longest wait, 2 each on a tie, and doubles the last two stops", () => {
		const ctx = context(4);
		const s = standing(ctx);
		all(ctx, s, { a: 0, b: 0, c: 1 });
		s.places["a"].wait = 2;
		seats.advance(ctx, s);
		expect(s.totals).toEqual({ a: 3, b: 0, c: 0, d: 0 });
		// The one who missed out needs a new stranger, the other keeps waiting.
		expect(s.places).toEqual({ c: { seat: 1, wait: 1 } });
		const tie = standing(ctx, 4);
		all(ctx, tie, { a: 0, b: 0 });
		seats.advance(ctx, tie);
		expect(tie.totals).toMatchObject({ a: 4, b: 4 });
	});
	it("starts the wait over when you switch, even if you come back", () => {
		const ctx = context(4);
		const s = standing(ctx);
		all(ctx, s, { a: 1, b: 1 });
		seats.advance(ctx, s);
		seats.advance(ctx, s);
		expect(s.places["a"].wait).toBe(2);
		stand(ctx, s, "a", 1);
		expect(s.places["a"].wait).toBe(2);
		stand(ctx, s, "b", 2);
		stand(ctx, s, "b", 1);
		expect(s.places["b"].wait).toBe(1);
	});
	it("never ends Stand early", () => {
		const ctx = context(4);
		const s = standing(ctx);
		all(ctx, s, { a: 0, b: 0, c: 0, d: 0 });
		expect(seats.pending(ctx, s)).toMatchObject({ early: false, counts: true });
	});

	const grandma = (ctx: GameContext, stop = 1, who = ["a", "b"]): SeatsState => {
		const s = standing(ctx, stop);
		for (const id of who) {
			stand(ctx, s, id, 0);
		}
		seats.advance(ctx, s);
		seats.advance(ctx, s);
		return s;
	};
	it("only sends grandma after stop 1, when two or more just sat", () => {
		const ctx = context(4);
		expect(grandma(ctx, 0).step).toBe("stand");
		expect(grandma(ctx, 1, ["a"]).step).toBe("stand");
		expect(grandma(ctx, 1).step).toBe("grandma");
		const two = context(4, { rule: "twoGrandmas" });
		expect(grandma(two, 1).step).toBe("stand");
		expect(grandma(two, 1, ["a", "b", "c"]).step).toBe("grandma");
	});
	it("keeps a sleeper's points only if someone stood up", () => {
		const ctx = context(4);
		const s = grandma(ctx);
		expect(seats.act(ctx, s, "a", { do: "sleep", on: true })).toBeNull();
		expect(seats.act(ctx, s, "b", { do: "sleep", on: false })).toBeNull();
		expect(seats.act(ctx, s, "c", { do: "point", who: "a" })).toBeNull();
		expect(seats.act(ctx, s, "d", { do: "point", who: "b" })).toBeNull();
		seats.advance(ctx, s);
		expect(s.totals).toEqual({ a: 2, b: 1, c: 1, d: 0 });
	});
	it("gives every sleeper 0 if nobody stood, and still pays for pointing", () => {
		const ctx = context(4);
		const s = grandma(ctx, 4);
		expect(s.totals).toMatchObject({ a: 4, b: 4 });
		seats.act(ctx, s, "a", { do: "sleep", on: true });
		// No choice means they slept, and no pointing means no points.
		seats.act(ctx, s, "c", { do: "point", who: "b" });
		seats.advance(ctx, s);
		expect(s.totals).toEqual({ a: 0, b: 0, c: 2, d: 0 });
	});
	it("needs two to stand under the two grandmas rule", () => {
		const ctx = context(5, { rule: "twoGrandmas" });
		const s = grandma(ctx, 1, ["a", "b", "c"]);
		seats.act(ctx, s, "b", { do: "sleep", on: false });
		seats.advance(ctx, s);
		expect(s.totals).toMatchObject({ a: 0, b: 1, c: 0 });
	});
	it("only lets sitters sleep and standers point", () => {
		const ctx = context(4);
		const s = grandma(ctx);
		expect(seats.act(ctx, s, "c", { do: "sleep", on: true })).not.toBeNull();
		expect(seats.act(ctx, s, "a", { do: "point", who: "b" })).not.toBeNull();
		expect(seats.act(ctx, s, "c", { do: "point", who: "d" })).not.toBeNull();
	});
	it("lets a hunter cut in once, early, right in front of the target", () => {
		const ctx = context(4, { hunts: hunt });
		const s = standing(ctx);
		expect(seats.act(ctx, s, "a", { do: "cut" })).not.toBeNull();
		all(ctx, s, { b: 0, c: 0 });
		s.places["b"].wait = 3;
		s.places["c"].wait = 2;
		expect(seats.act({ ...ctx, now: 6001 }, s, "a", { do: "cut" })).not.toBeNull();
		expect(seats.act({ ...ctx, now: 6000 }, s, "a", { do: "cut" })).toBeNull();
		const { places } = seats.view(ctx, s, "c") as { places: Record<Id, unknown> };
		expect(places).toMatchObject({
			a: { seat: 0, wait: 3, behind: false },
			b: { seat: 0, wait: 3, behind: true },
			c: { wait: 2 },
		});
		expect(seats.act(ctx, s, "a", { do: "cut" })).not.toBeNull();
		seats.advance(ctx, s);
		expect(s.totals).toEqual({ a: 3, b: 0, c: 0, d: 0 });
	});
	it("always lets someone off, and nobody stays past four stops", () => {
		const env = { now: 0, random: seeded(3) };
		const stranger = (stop: number) => ({
			object: "book" as const,
			habit: "honest" as const,
			stop,
			leaving: false,
			sign: false,
		});
		for (let i = 0; i < 300; i++) {
			const list = [stranger(1), stranger(2), stranger(4)];
			decide(env, list);
			expect(list[2].leaving).toBe(true);
			const lucky = [stranger(1), stranger(2)];
			decide({ now: 0, random: () => 0.99 }, lucky);
			expect(lucky.map((x) => x.leaving)).toEqual([false, true]);
		}
	});
	it("deals each object one habit, unless everyone holds a coffee", () => {
		const s = seats.start(context(8));
		expect(Object.values(s.means).sort()).toEqual(["fidgety", "honest", "still"]);
		expect(s.strangers).toHaveLength(5);
		expect(s.strangers.every((x) => x.habit === s.means[x.object])).toBe(true);
		const coffee = seats.start(context(8, { rule: "allCoffee" }));
		expect(coffee.strangers.every((x) => x.object === "coffee")).toBe(true);
	});
	it("has the conductor stand still and give up his seat", () => {
		const ctx = context(4, { isDoorman: (id) => id === "a" });
		const s = standing(ctx, 1);
		seats.auto(ctx, s, "a");
		const { seat } = s.places["a"];
		s.strangers.forEach((x, i) => (x.leaving = i === seat));
		stand(ctx, s, "b", seat);
		seats.advance(ctx, s);
		seats.advance(ctx, s);
		seats.auto(ctx, s, "a");
		seats.advance(ctx, s);
		expect(s.totals).toMatchObject({ a: 1, b: 2 });
	});
});

describe("Wrong Train", () => {
	const rider = (side: 0 | 1, follows: Id | null) => ({
		side,
		bag: { thing: "x", leans: side, explains: ["", ""] as [string, string] },
		excuse: null,
		byConductor: false,
		follows,
		says: null,
	});
	const ride = (riders: Record<Id, ReturnType<typeof rider>>) => ({
		places: ["x", "y"] as [string, string],
		riders,
		order: Object.keys(riders),
	});

	it("pays 3 for your own train, 2 per tricked follower and 1 per friend", () => {
		const r = ride({ a: rider(0, "b"), b: rider(0, "c"), c: rider(1, "b"), d: rider(1, null) });
		expect(rideScores(r, 1)).toEqual({ a: 3, b: 1 + 2, c: 2, d: 0 });
		expect(rideScores(r, 2)).toEqual({ a: 6, b: 6, c: 4, d: 0 });
	});
	it("counts three followers at most, the best ones first", () => {
		const r = ride({
			a: rider(0, null),
			b: rider(0, "a"),
			c: rider(0, "a"),
			d: rider(1, "a"),
			e: rider(1, "a"),
		});
		expect(rideScores(r, 1)["a"]).toBe(2 + 2 + 1);
	});
	it("splits evenly, and shares out the smaller train", () => {
		for (let seed = 1; seed < 40; seed++) {
			const env = { now: 0, random: seeded(seed) };
			for (let n = 3; n <= 8; n++) {
				const small: Record<Id, number> = Object.fromEntries(names(n).map((id) => [id, 0]));
				for (const sides of dealSides(env, names(n))) {
					const on = names(n).filter((id) => sides[id] === 0).length;
					expect(Math.abs(n - 2 * on)).toBe(n % 2);
					for (const id of names(n)) {
						small[id] += Number((sides[id] === 0) === on < n / 2);
					}
				}
				if (n % 2) {
					const turns = Object.values(small);
					expect(Math.max(...turns) - Math.min(...turns)).toBeLessThanOrEqual(1);
				}
			}
		}
	});
	it("deals one or two misleading things, and none twice", () => {
		for (let seed = 1; seed < 40; seed++) {
			for (let n = 3; n <= 8; n++) {
				const s = trains.start(context(n, { random: seeded(seed) }));
				expect(new Set(s.rides.map((r) => r.places[0])).size).toBe(3);
				for (const r of s.rides) {
					const riders = Object.values(r.riders);
					const liars = riders.filter((x) => x.bag.leans !== x.side);
					expect(liars).toHaveLength(n < 6 ? 1 : 2);
					expect(new Set(liars.map((x) => x.side)).size).toBe(liars.length);
					expect(new Set(riders.map((x) => x.bag.thing)).size).toBe(n);
				}
			}
		}
	});
	it("follows the bag house rules", () => {
		const honest = trains.start(context(8, { rule: "honestBags" }));
		const riders = honest.rides.flatMap((r) => Object.values(r.riders));
		expect(riders.every((x) => x.bag.leans === x.side)).toBe(true);
		const same = trains.start(context(8, { rule: "sameBag" }));
		for (const r of same.rides) {
			expect(new Set(Object.values(r.riders).map((x) => x.bag.thing)).size).toBe(1);
		}
	});
	it("shows a hunter one ticket, once", () => {
		const ctx = context(4, { hunts: hunt });
		const s = trains.start(ctx);
		trains.advance(ctx, s);
		expect(trains.act(ctx, s, "a", { do: "peek" })).not.toBeNull();
		trains.advance(ctx, s);
		expect(trains.act(ctx, s, "c", { do: "peek" })).not.toBeNull();
		expect(trains.act(ctx, s, "a", { do: "peek" })).toBeNull();
		const side = s.rides[0].riders["b"].side;
		expect(trains.view(ctx, s, "a")["peek"]).toEqual({ who: "b", side });
		expect(trains.view(ctx, s, "b")["peek"]).toBeNull();
		expect(trains.act(ctx, s, "a", { do: "peek" })).not.toBeNull();
	});
	it("fills in quick lines and lets people switch until zero", () => {
		const ctx = context(4);
		const s = trains.start(ctx);
		s.rides[0].places = ["Coney Island in July", "Jury duty"];
		for (let i = 0; i < 3; i++) {
			trains.advance(ctx, s);
		}
		const { lines } = trains.view(ctx, s, "a") as { lines: Array<string> };
		expect(lines[0]).toBe("I'm going to Coney Island in July.");
		expect(lines[1]).toBe("I'm going to jury duty.");
		expect(trains.act(ctx, s, "a", { do: "follow", who: "a" })).not.toBeNull();
		expect(trains.act(ctx, s, "a", { do: "follow", who: "b" })).toBeNull();
		expect(trains.act(ctx, s, "a", { do: "follow", who: "c" })).toBeNull();
		expect(trains.pending(ctx, s).early).toBe(false);
		const { riders } = trains.view(ctx, s, "a") as { riders: Array<{ text: string }> };
		expect(riders[0].text).toBe("(looks away)");
	});
});

describe("Not to Scale", () => {
	it("only takes maps that follow the rules", () => {
		const line = (p: Array<Stop>, c = 0) => ({ c, p });
		const fine = line([
			[0, 0],
			[5, 0],
			[8, 3],
			[8, 19],
			[31, 19],
		]);
		expect(readMap([fine], 5)).toEqual([fine]);
		expect(readMap([], 5)).toEqual([]);
		const bad: Array<unknown> = [
			null,
			[null],
			[line([[0, 0]])],
			[line(Array.from({ length: 9 }, (_, i): Stop => [i, 0]))],
			[
				line([
					[0, 0],
					[2, 1],
				]),
			],
			[
				line([
					[0, 0],
					[0, 0],
				]),
			],
			[
				line([
					[0, 0],
					[32, 0],
				]),
			],
			[
				line([
					[0, 0],
					[0, 20],
				]),
			],
			[
				line([
					[0.5, 0],
					[2, 0],
				]),
			],
			[
				line(
					[
						[0, 0],
						[1, 1],
					],
					5,
				),
			],
			[fine, fine],
			[
				{
					c: 0,
					p: [
						[0, 0, 0],
						[1, 1, 1],
					],
				},
			],
		];
		for (const b of bad) {
			expect(readMap(b, 5), JSON.stringify(b)).toBeNull();
		}
		const six = [0, 1, 2, 3, 4].map((c) =>
			line(
				[
					[0, c],
					[3, c],
				],
				c,
			),
		);
		expect(readMap(six, 5)).not.toBeNull();
		expect(readMap(six, 3)).toBeNull();
	});
	it("snaps every click to a legal stop", () => {
		const random = seeded(5);
		const { width, height } = settings.maps.grid;
		for (let i = 0; i < 3000; i++) {
			const from = snap(null, [random() * width, random() * height]);
			const to = snap(from, [random() * (width + 6) - 3, random() * (height + 6) - 3]);
			expect(readMap([{ c: 0, p: [from, to] }], 5), `${from} to ${to}`).not.toBeNull();
		}
		expect(snap([5, 5], [9, 5.4])).toEqual([9, 5]);
		expect(snap([5, 5], [8.2, 7.9])).toEqual([8, 8]);
	});
	it("spots fakes that are too close", () => {
		expect(tooClose("A horse at the dentist", "horse at dentist!!")).toBe(true);
		expect(tooClose("A horse at the dentist", "A house at the dentits")).toBe(false);
		expect(tooClose("A horse at the dentist", "A house at the dentist")).toBe(true);
		expect(tooClose("A horse at the dentist", "My uncle's knee")).toBe(false);
		expect(titleStyle(" a sad umbrella. ")).toBe("A SAD UMBRELLA");
	});
	it("gives every map two fakers, everyone two maps, and hunters their target's", () => {
		for (let seed = 1; seed < 60; seed++) {
			const env = { now: 0, random: seeded(seed) };
			for (let n = 3; n <= 8; n++) {
				const hunts = [
					{ hunter: "a", target: "b" },
					...(n > 4 ? [{ hunter: "d", target: "c" }] : []),
				];
				const got = assignFakers(env, names(n), hunts, nobody);
				const jobs = Object.values(got).flat();
				for (const id of names(n)) {
					expect(got[id]).toHaveLength(2);
					expect(new Set([id, ...got[id]]).size).toBe(3);
					expect(jobs.filter((x) => x === id)).toHaveLength(2);
				}
				for (const h of hunts) {
					expect(got[h.target]).toContain(h.hunter);
				}
			}
		}
		const env = { now: 0, random: seeded(1) };
		expect(assignFakers(env, ["a", "b"], [], nobody)).toEqual({ a: ["b"], b: ["a"] });
		expect(assignFakers(env, ["a"], [], nobody)).toEqual({ a: [] });
	});
	it("keeps two people free to guess each other's maps", () => {
		const isBot = (id: Id) => id === "c" || id === "d";
		const env = { now: 0, random: seeded(1) };
		expect(assignFakers(env, names(4), [], isBot)).toEqual({
			a: ["c", "d"],
			b: ["c", "d"],
			c: ["a", "b"],
			d: ["a", "b"],
		});
		const hunted = assignFakers(env, names(4), hunt, isBot);
		expect(hunted["b"]).toContain("a");
		expect(hunted["b"].filter(isBot)).toHaveLength(1);
		expect(hunted["a"].every(isBot)).toBe(true);
		const jobs = Object.values(hunted).flat();
		for (const id of names(4)) {
			expect(hunted[id]).not.toContain(id);
			expect(jobs.filter((x) => x === id)).toHaveLength(2);
		}
	});

	const reading = (ctx: GameContext, fakes = true): MapsState => {
		const s = maps.start(ctx);
		while (s.step !== "rename") {
			maps.advance(ctx, s);
		}
		if (fakes) {
			s.maps.forEach((m, i) =>
				m.fakers.forEach((id, k) => {
					const text = `Something else entirely ${["one", "two"][k]}`;
					expect(maps.act(ctx, s, id, { do: "rename", map: i, text })).toBeNull();
				}),
			);
		}
		maps.advance(ctx, s);
		return s;
	};
	it("pays 1 to the finder, 2 to the artist and 2 for each fooled player", () => {
		const ctx = context(5);
		const s = reading(ctx);
		const m = s.maps[0];
		const [f1, f2] = m.fakers;
		const rest = names(5).filter((id) => id !== m.artist && !m.fakers.includes(id));
		const real = m.options.findIndex((o) => o.real);
		const by = (id: Id) => m.options.findIndex((o) => o.by === id);
		const house = m.options.findIndex((o) => !o.real && o.by === null);
		const pick = (id: Id, title: number) => maps.act(ctx, s, id, { do: "pick", title });
		expect(pick(m.artist, real)).not.toBeNull();
		expect(pick(f1, by(f1))).not.toBeNull();
		expect(pick(f1, real)).toBeNull();
		expect(pick(f2, by(f1))).toBeNull();
		expect(pick(rest[0], by(f1))).toBeNull();
		expect(pick(rest[1], house)).toBeNull();
		maps.advance(ctx, s);
		maps.advance(ctx, s);
		expect(s.totals).toEqual({
			[m.artist]: 2,
			[f1]: 1 + 4,
			[f2]: 0,
			[rest[0]]: 0,
			[rest[1]]: 0,
		});
	});
	it("always hangs four different titles, and pays nobody for the game's own", () => {
		for (const fakes of [true, false]) {
			const ctx = context(8);
			const s = reading(ctx, fakes);
			for (const m of s.maps) {
				expect(m.options).toHaveLength(4);
				expect(m.options.filter((o) => o.by !== null)).toHaveLength(fakes ? 2 : 0);
				expect(m.options.some((o) => o.text === m.stock[2])).toBe(true);
				const all = m.options.flatMap((o) => (o.real ? [o.text] : [o.text, o.spare]));
				expect(new Set(all).size).toBe(7);
			}
		}
	});
	it("swaps out a covered fake, but not a covered real title", () => {
		const covered = new Set<string>();
		const ctx = context(5, { covered: (t) => covered.has(t) });
		const s = reading(ctx);
		const m = s.maps[0];
		const k = m.options.findIndex((o) => o.by !== null);
		const real = m.options.findIndex((o) => o.real);
		const picker = names(5).find((id) => id !== m.artist && id !== m.options[k].by)!;
		maps.act(ctx, s, picker, { do: "pick", title: k });
		covered.add(`0:title:0:0:${k}`).add(`0:title:0:0:${real}`);
		const titles = maps.view(ctx, s, picker)["titles"] as Array<{ text: string }>;
		expect(titles[k].text).toBe(titleStyle(m.options[k].spare));
		expect(titles[real].text).toBe(titleStyle(m.title));
		maps.advance(ctx, s);
		maps.advance(ctx, s);
		expect(Object.values(s.totals).every((n) => n === 0)).toBe(true);
	});
	it("sends back a fake that matches a title already there", () => {
		const ctx = context(4);
		const s = maps.start(ctx);
		while (s.step !== "rename") {
			maps.advance(ctx, s);
		}
		const m = s.maps[0];
		const [f1, f2] = m.fakers;
		const rename = (id: Id, text: string) => maps.act(ctx, s, id, { do: "rename", map: 0, text });
		expect(rename(f1, m.title.toLowerCase())).toMatch(/close/);
		expect(rename(f1, m.stock[2])).toMatch(/close/);
		expect(rename(f1, "Ten angry geese")).toBeNull();
		expect(rename(f1, "Ten angry geese!")).toBeNull();
		expect(rename(f2, "ten angry geese")).toMatch(/close/);
		expect(rename(m.artist, "Mine")).not.toBeNull();
	});
	it("gives a hunted artist three lines, in the first round only", () => {
		const ctx = context(4, { hunts: hunt });
		const s = maps.start(ctx);
		const most = () => Object.fromEntries(s.maps.map((m) => [m.artist, m.most]));
		while (s.step !== "draw") {
			maps.advance(ctx, s);
		}
		expect(most()).toEqual({ a: 5, b: 3, c: 5, d: 5 });
		const first = s.maps.map((m) => m.title);
		while (s.round === 0) {
			maps.advance(ctx, s);
		}
		expect(most()).toEqual({ a: 5, b: 5, c: 5, d: 5 });
		expect(new Set([...first, ...s.maps.map((m) => m.title)]).size).toBe(8);
	});
	it("never shows the conductor's map or lets him rename one", () => {
		const ctx = context(5, { isDoorman: (id) => id === "a" });
		const s = reading(ctx);
		const seen = new Set<Id>();
		while (s.step === "read" || s.step === "reveal") {
			seen.add(s.maps[s.map].artist);
			expect(s.maps[s.map].fakers).not.toContain("a");
			if (!maps.advance(ctx, s)) {
				break;
			}
		}
		expect([...seen].sort()).toEqual(["b", "c", "d", "e"]);
	});
});

describe("bots in the subway", () => {
	const isBot = (id: Id) => id > "b";
	it("write their own fakes, hand in their own maps and never pick their own", () => {
		for (let seed = 1; seed < 30; seed++) {
			const ctx = context(4, { isBot, random: seeded(seed) });
			const s = maps.start(ctx);
			for (let next = maps.advance(ctx, s); next; next = maps.advance(ctx, s)) {
				for (const id of ["c", "d"]) {
					for (let i = 0; i < 4; i++) {
						const plan = maps.bot(ctx, s, id, mind());
						if (plan && plan !== "keep") {
							expect(maps.act(ctx, s, id, plan.act)).toBeNull();
						}
					}
				}
				if (s.step === "draw") {
					const own = s.maps.filter((m) => isBot(m.artist));
					expect(own.every((m) => m.lines.length > 0)).toBe(true);
				}
				if (s.step === "rename") {
					expect(maps.pending(ctx, s).done).toEqual(["c", "d"]);
				}
			}
		}
	});
	it("choose once per stop, sleep and point, and cut in when hunting", () => {
		const ctx = context(4, { isBot, hunts: [{ hunter: "c", target: "a" }] });
		const s = seats.start(ctx);
		seats.advance(ctx, s);
		seats.act(ctx, s, "a", { do: "stand", seat: 1 });
		const plan = seats.bot(ctx, s, "c", mind());
		expect(plan).toMatchObject({ act: { do: "cut" } });
		expect(seats.act(ctx, s, "c", { do: "cut" })).toBeNull();
		expect(seats.bot(ctx, s, "c", mind())).toBeNull();
		const other = seats.bot(ctx, s, "d", mind());
		expect(other).toMatchObject({ act: { do: "stand" } });
	});
	it("follow someone whose bag suits their train", () => {
		for (let seed = 1; seed < 40; seed++) {
			const ctx = context(6, { isBot, random: seeded(seed) });
			const s = trains.start(ctx);
			for (let i = 0; i < 3; i++) {
				trains.advance(ctx, s);
			}
			const { riders } = s.rides[0];
			const plan = trains.bot(ctx, s, "c", mind());
			if (!plan || plan === "keep") {
				throw new Error("The bot didn't follow anyone");
			}
			const who = plan.act["who"] as Id;
			expect(who).not.toBe("c");
			const suits = names(6).some((x) => x !== "c" && riders[x].bag.leans === riders["c"].side);
			expect(riders[who].bag.leans === riders["c"].side).toBe(suits);
		}
	});
});

describe("questions and awards", () => {
	const facts = (moments: Array<Moment>, o: Partial<MatchFacts> = {}): MatchFacts => ({
		players: names(4),
		moments,
		rides: [],
		name: (id) => id.toUpperCase(),
		isDoorman: nobody,
		covered: nobody,
		...o,
	});
	const env = { now: 0, random: seeded(1) };
	const map: Moment = {
		kind: "map",
		by: "a",
		lines: [
			{
				c: 0,
				p: [
					[0, 0],
					[4, 0],
				],
			},
		],
		titles: ["W", "X", "Y", "Z"],
		real: 2,
		right: 1,
		fakes: [
			{ by: "b", text: "W", picks: 1, target: "3:title:0:0:0" },
			{ by: "c", text: "X", picks: 0, target: "3:title:0:0:1" },
		],
		target: "3:map:0:0",
	};
	it("ask about pitches with coins, maps and picked fakes", () => {
		const qs = subway.questions(
			facts([
				map,
				{ kind: "pitch", text: "Buy it", by: "b", coins: 2, target: "0:pitch:0:1" },
				{ kind: "pitch", text: "Or this", by: "c", coins: 0, target: "0:pitch:0:2" },
				{ kind: "slept", by: "d" },
				{ kind: "stood", by: "a" },
				{ kind: "stood", by: "b" },
			]),
			env,
		);
		expect(qs.map((q) => q.kind).sort()).toEqual(["fake", "map", "pitch", "slept"]);
		const title = qs.find((q) => q.kind === "map")!;
		expect(title.options[title.answer]).toEqual({ text: "Y" });
		expect(title.map).toHaveLength(1);
		const fake = qs.find((q) => q.kind === "fake")!;
		expect(fake.options).not.toContainEqual({ player: "a" });
		expect(fake.options[fake.answer]).toEqual({ player: "b" });
	});
	it("drop anything covered or by someone who left", () => {
		const covered = (t: string) => t === "3:map:0:0";
		expect(subway.questions(facts([map], { covered }), env)).toEqual([]);
		expect(subway.awards(facts([map], { covered }))).toEqual([]);
		expect(subway.awards(facts([map], { isDoorman: (id) => id === "a" }))).toEqual([]);
	});
	it("give out the six awards", () => {
		const awards = subway.awards(
			facts(
				[
					map,
					{ kind: "pitch", text: "Buy it", by: "b", coins: 2, target: "t" },
					{ kind: "slept", by: "d" },
					{ kind: "tricked", by: "c", count: 2 },
					{ kind: "hunt", by: "a", levels: 3 },
				],
				{
					rides: [
						{
							n: 0,
							a: "a",
							b: "b",
							lines: { a: 0 },
							choices: { a: "close", b: "hold" },
							gains: {},
							stake: 2,
							open: true,
						},
					],
				},
			),
		);
		expect(awards.map((a) => [a.title, a.who])).toEqual([
			["Salesperson of the Year", "b"],
			["Most Lost Map", "a"],
			["Biggest Betrayal", "a"],
			["Heaviest Sleeper", "d"],
			["Worst Directions", "c"],
			["Longest Hunt", "a"],
		]);
	});
});
