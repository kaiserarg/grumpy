import { describe, expect, it } from "vite-plus/test";
import { botPlan } from "../src/game/bot.ts";
import { isRude, tidy } from "../src/game/filter.ts";
import { disconnect, humans, join } from "../src/game/room.ts";
import type { RoomState } from "../src/game/room.ts";
import { settings } from "../src/game/settings.ts";
import type { BotMind, Id, Person, Personality, Ride } from "../src/game/types.ts";
import content from "../src/sets/nyc-apartment/content.json" with { type: "json" };
import type { InterruptState } from "../src/sets/nyc-subway/interrupt.ts";
import type { NotesState } from "../src/sets/nyc-apartment/notes.ts";
import type { PackagesState } from "../src/sets/nyc-apartment/packages.ts";
import { inkUsed, makeLineup, readStrokes } from "../src/sets/nyc-apartment/pets.ts";
import type { PetsState } from "../src/sets/nyc-apartment/pets.ts";
import type { ShowerState } from "../src/sets/nyc-apartment/shower.ts";
import { addFeature, sketch } from "../src/sets/nyc-apartment/sketch.ts";
import { seeded, Table } from "./helpers.ts";

const botOf = (t: Table): Person => t.s.people.find((p) => p.bot)!;
const { canvas, ink } = settings.pets;

describe("the seats", () => {
	it("goes to a bot with three people, and never with four or more", () => {
		const t = new Table(3);
		t.start();
		const bot = botOf(t);
		expect(t.s.match!.players).toEqual([...t.ids, bot.id]);
		expect(content.bot.names).toContain(bot.name);
		expect(t.view(t.ids[0]).people.map((p) => p.bot)).toEqual([false, false, false, true]);
		for (const n of [4, 5, 8]) {
			const full = new Table(n);
			full.start();
			expect(full.s.people.some((p) => p.bot)).toBe(false);
		}
	});

	it("is a fresh bot every match, and gone in the lobby", () => {
		const t = new Table(3, 2, { kind: "quick" });
		t.start();
		const first = botOf(t).id;
		t.play();
		t.must(t.ids[0], { do: "again" });
		expect(t.s.people).toHaveLength(3);
		t.start();
		expect(botOf(t).id).not.toBe(first);
	});

	it("can't be taken with an empty key, hosted or voted out", () => {
		const t = new Table(3);
		t.start();
		const bot = botOf(t);
		const r = join(t.s, t.env, { key: "", name: "Sneaky", newKey: "k" });
		expect(r).toMatchObject({ ok: true });
		expect(r.ok && r.id).not.toBe(bot.id);
		expect(t.act(t.ids[0], { do: "voteRemove", who: bot.id })).toMatch(/can't/);
		for (const id of t.ids) {
			disconnect(t.s, t.env, id);
		}
		expect(t.view(null).host).not.toBe(bot.id);
	});

	it("goes to the first late arrival at the next game, with its floors and hunts", () => {
		const t = new Table(3, 8);
		t.start();
		t.until("game:notes:write");
		const bot = botOf(t).id;
		const [late, later] = [t.add("Late"), t.add("Later")];
		t.play((x) => x.s.phase.name === "trust:reveal");
		const m = t.s.match!;
		const floors = m.levels[bot];
		m.hunts = [
			{ hunter: t.ids[0], target: bot },
			{ hunter: bot, target: t.ids[1] },
		];
		t.play((x) => x.s.match!.index === 1);
		expect(m.players).toHaveLength(5);
		expect(m.players).not.toContain(bot);
		expect(m.players[3]).toBe(late);
		expect(m.levels[late]).toBe(floors);
		expect(m.players).toContain(later);
		expect(m.hunts).toEqual([
			{ hunter: t.ids[0], target: late },
			{ hunter: late, target: t.ids[1] },
		]);
		t.play();
		expect(humans(t.s)).toContain(m.winner);
	});

	it("fills up to four, with different names and personalities", () => {
		for (let seed = 1; seed <= 20; seed++) {
			const t = new Table(2, seed);
			t.start();
			const bots = t.s.people.filter((p) => p.bot);
			expect(bots).toHaveLength(2);
			expect(bots[0].name).not.toBe(bots[1].name);
			expect(bots[0].bot!.personality).not.toBe(bots[1].bot!.personality);
		}
	});

	it("starts a public room 60, 45 or 20 seconds after the second, third or fourth", () => {
		for (const [n, wait] of [
			[2, 60],
			[3, 45],
			[4, 20],
			[6, 20],
		] as const) {
			const t = new Table(n - 1, 1, { visibility: "public" });
			t.wait(5);
			t.add("Last");
			t.wait(wait - 1);
			expect(t.s.phase.name).toBe("lobby");
			t.wait(1);
			expect(t.s.phase.name).toBe("pickGames");
		}
	});

	it("keeps the public countdown when someone refreshes the lobby", () => {
		const t = new Table(2, 1, { visibility: "public" });
		disconnect(t.s, t.env, t.ids[1]);
		expect(t.s.phase.endsAt).toBeNull();
		join(t.s, t.env, { key: "secret-key-2", newKey: "unused" });
		t.wait(60);
		expect(t.s.phase.name).toBe("pickGames");
	});
});

describe("two people", () => {
	it("plays all four games, and rides together at the end for double", () => {
		for (let seed = 1; seed <= 15; seed++) {
			const t = new Table(2, seed);
			t.start();
			expect(t.view(t.ids[0]).match!.games).toEqual(["notes", "shower", "packages", "pets"]);
			t.play();
			const last = t.s.match!.rides.filter((r) => r.n === 3);
			expect(last.some((r) => t.ids.includes(r.a) && t.ids.includes(r.b!))).toBe(true);
			expect(last.every((r) => r.stake === 4)).toBe(true);
			expect(t.ids).toContain(t.s.match!.winner);
			expect(t.s.people.every((p) => p.missed === 0)).toBe(true);
		}
	});

	it("leaves judging notes to people, and gives a point each when nobody can", () => {
		let shared = 0;
		for (const bots of [1, 2]) {
			for (let seed = 1; seed <= 12; seed++) {
				const t = new Table(2, seed);
				t.must(t.ids[0], { do: "bots", bots });
				t.start();
				const voted = new Set<number>();
				t.play((x) => {
					if (x.s.phase.name === "game:notes:vote") {
						const g = x.s.match!.game as NotesState;
						g.batches[g.batch].forEach((i) => voted.add(i));
					}
					return x.s.phase.name === "game:notes:reveal";
				});
				const g = t.s.match!.game as NotesState;
				const points: Record<string, number> = {};
				const add = (id: string, n: number) => (points[id] = (points[id] ?? 0) + n);
				g.fights.forEach((f, i) => {
					const judges = t.ids.filter((id) => id !== f.author && id !== f.replier);
					expect(Object.keys(f.votes).sort()).toEqual(judges.sort());
					expect(f.unjudged).toBe(judges.length === 0);
					expect(voted.has(i)).toBe(judges.length > 0);
					shared += Number(f.unjudged);
					const votes = Object.values(f.votes);
					add(f.author, f.unjudged ? 1 : votes.filter((v) => v === "note").length);
					add(f.replier, f.unjudged ? 1 : votes.filter((v) => v === "reply").length);
				});
				expect(Object.keys(g.picks).sort()).toEqual([...t.ids].sort());
				for (const [k] of Object.values(g.picks)) {
					add(g.replies[k].by, 2);
				}
				expect(t.view(t.ids[0]).stage["scores"]).toEqual(points);
			}
		}
		expect(shared).toBeGreaterThan(0);
	});

	it("takes turns on whose poster only the one bot can guess", () => {
		for (let seed = 1; seed <= 20; seed++) {
			const t = new Table(2, seed);
			t.must(t.ids[0], { do: "bots", bots: 1 });
			t.start();
			t.play((x) => x.s.match!.index === 3);
			const [a, b] = t.ids;
			t.s.match!.hunts = seed % 2 ? [{ hunter: a, target: b }] : [];
			const onlyBot = [0, 1].map((round) => {
				t.play((x) => {
					const g = x.s.match!.game as PetsState | null;
					return x.s.phase.name === "game:pets:ruin" && g?.round === round;
				});
				const { posters } = t.s.match!.game as PetsState;
				expect(new Set(posters.map((p) => p.vandal)).size).toBe(3);
				expect(posters.every((p) => p.vandal !== p.artist)).toBe(true);
				return posters
					.filter((p) => t.ids.includes(p.artist) && t.ids.includes(p.vandal!))
					.map((p) => p.artist);
			});
			expect(onlyBot.flat().sort()).toEqual([a, b].sort());
			if (seed % 2) {
				expect(onlyBot[0]).toEqual([b]);
			}
		}
	});

	it("has the bots tip every coin to other people's pitches", () => {
		for (let seed = 1; seed <= 10; seed++) {
			const t = new Table(2, seed, { set: "nyc-subway" });
			t.start();
			t.play((x) => x.s.phase.name === "game:sorry-to-interrupt:results");
			const g = t.s.match!.game as InterruptState;
			for (const [pitches, coins] of [
				[g.pitches, 4],
				[g.salePitches, 2],
			] as const) {
				for (const id of t.s.match!.players) {
					expect(pitches.reduce((n, p) => n + (p.tips[id] ?? 0), 0)).toBe(coins);
					expect(pitches.find((p) => p.by === id)!.tips[id] ?? 0).toBe(0);
				}
			}
			expect(botOf(t).missed).toBe(0);
		}
	});

	it("always leaves a person to guess, unless one is hunting the other", () => {
		for (let seed = 1; seed <= 30; seed++) {
			const t = new Table(2, seed);
			t.start();
			const people = t.ids;
			t.play((x) => x.s.match!.index === 3);
			const hunting = seed % 3 === 0;
			const bot = botOf(t).id;
			t.s.match!.hunts = hunting
				? [{ hunter: people[0], target: people[1] }]
				: [{ hunter: bot, target: people[1] }];
			for (const round of [0, 1]) {
				t.play((x) => {
					const g = x.s.match!.game as PetsState | null;
					return x.s.phase.name === "game:pets:ruin" && g?.round === round;
				});
				const posters = (t.s.match!.game as PetsState).posters;
				const alone = posters.filter(
					(p) => !people.some((id) => id !== p.artist && id !== p.vandal),
				);
				expect(posters.every((p) => p.vandal !== null && p.vandal !== p.artist)).toBe(true);
				if (hunting && round === 0) {
					expect(alone.map((p) => [p.artist, p.vandal])).toEqual([[people[1], people[0]]]);
				} else {
					expect(alone).toEqual([]);
					for (const p of posters) {
						expect(people.includes(p.artist)).not.toBe(people.includes(p.vandal!));
					}
				}
				if (!hunting) {
					expect(posters.find((p) => p.artist === people[1])!.vandal).toBe(bot);
				}
			}
		}
	});
});

describe("dropping out", () => {
	const nextGame = (t: Table) => {
		const now = t.s.match!.index;
		t.play((x) => x.s.match!.index > now);
	};
	const inPlay = (t: Table) => t.s.match!.players.map((id) => t.s.people.find((p) => p.id === id)!);

	it("gives the doorman's seat to a bot at the next game, and back on return", () => {
		const t = new Table(4, 3);
		t.start();
		t.until("game:notes:write");
		const gone = t.ids[3];
		disconnect(t.s, t.env, gone);
		t.play((x) => x.s.phase.name === "trust:reveal");
		const floors = t.s.match!.levels[gone];
		nextGame(t);
		expect(inPlay(t).filter((p) => p.bot)).toHaveLength(1);
		expect(t.s.match!.players).toHaveLength(4);
		const bot = inPlay(t).find((p) => p.bot)!.id;
		expect(t.s.match!.levels[bot]).toBe(floors);
		// Long gone, but the seat is still theirs.
		t.play((x) => x.s.phase.name === "trust:promise");
		expect(join(t.s, t.env, { key: "secret-key-4", newKey: "unused" })).toMatchObject({ id: gone });
		expect(t.s.match!.players).not.toContain(gone);
		t.play((x) => x.s.phase.name === "trust:reveal");
		const now = t.s.match!.levels[bot];
		nextGame(t);
		expect(t.s.match!.players).toContain(gone);
		expect(t.s.match!.levels[gone]).toBe(now);
		expect(inPlay(t).some((p) => p.bot)).toBe(false);
		t.play();
		expect(humans(t.s)).toHaveLength(4);
	});

	it("goes down to four seats, and the others sit out with their floors", () => {
		const t = new Table(6, 4);
		t.start();
		t.play((x) => x.s.phase.name === "game:shower:ready");
		for (const id of t.ids.slice(2)) {
			t.act(id, { do: "leave" });
		}
		nextGame(t);
		expect(inPlay(t).map((p) => !!p.bot)).toEqual([false, false, true, true]);
		const out = t.ids[5];
		const floors = t.s.match!.levels[out];
		join(t.s, t.env, { key: "secret-key-6", newKey: "unused" });
		nextGame(t);
		expect(t.s.match!.players).toContain(out);
		expect(t.s.match!.levels[out]).toBe(floors);
		expect(inPlay(t).filter((p) => p.bot)).toHaveLength(1);
		expect(t.s.match!.players).toHaveLength(4);
	});

	it("carries on with Per My Last Note when two are left", () => {
		const t = new Table(3, 5);
		t.start();
		t.play((x) => x.s.phase.name === "game:notes:building");
		t.act(t.ids[2], { do: "leave" });
		expect(t.s.phase.name).toBe("game:notes:building");
		nextGame(t);
		expect(inPlay(t).filter((p) => p.bot)).toHaveLength(2);
		t.play();
		expect(t.ids.slice(0, 2)).toContain(t.s.match!.winner);
	});
});

describe("the number of bots", () => {
	const count = (t: Table) => t.s.match!.players.filter((id) => !t.ids.includes(id)).length;

	it("is the host's to pick, in the lobby, and never leaves fewer than three seats", () => {
		const t = new Table(2, 1);
		const [host, guest] = t.ids;
		expect(t.view(host)).toMatchObject({ bots: 2, botChoices: [1, 2] });
		expect(t.act(guest, { do: "bots", bots: 1 })).toMatch(/host/);
		for (const bots of [0, 3, 1.5, "1", null]) {
			expect(t.act(host, { do: "bots", bots })).toMatch(/how many/);
		}
		t.must(host, { do: "bots", bots: 1 });
		expect(t.view(guest).bots).toBe(1);
		t.start();
		expect(count(t)).toBe(1);
		expect(t.act(host, { do: "bots", bots: 2 })).toMatch(/host/);
	});

	it("follows people joining and leaving the lobby", () => {
		const t = new Table(3, 1);
		expect(t.view(null)).toMatchObject({ bots: 1, botChoices: [0, 1, 2] });
		t.must(t.ids[0], { do: "bots", bots: 0 });
		expect(t.view(null).bots).toBe(0);
		t.act(t.ids[2], { do: "leave" });
		expect(t.view(null)).toMatchObject({ bots: 1, botChoices: [1, 2] });
		for (const [n, choices] of [
			[6, [0, 1, 2]],
			[7, [0, 1]],
			[8, [0]],
		] as const) {
			expect(new Table(n).view(null)).toMatchObject({ bots: 0, botChoices: choices });
		}
	});

	it("works in a room saved before hosts could pick", () => {
		const t = new Table(2, 1);
		delete (t.s as Partial<typeof t.s>).bots;
		expect(t.view(null).bots).toBe(2);
		t.start();
		expect(count(t)).toBe(2);
	});

	it("holds for the whole match, in both sets", () => {
		for (const set of ["nyc-apartment", "nyc-subway"]) {
			for (const [people, bots] of [
				[2, 1],
				[3, 0],
				[3, 2],
				[5, 1],
				[6, 2],
			] as const) {
				for (let seed = 1; seed <= 6; seed++) {
					const t = new Table(people, seed * 10 + people, { set });
					t.must(t.ids[0], { do: "bots", bots });
					t.start();
					t.play((x) => {
						expect(count(x)).toBe(bots);
						return false;
					});
					expect(t.s.match!.games).toHaveLength(4);
					expect(t.ids).toContain(t.s.match!.winner);
					expect(t.s.people.every((p) => p.missed === 0)).toBe(true);
				}
			}
		}
	});
});

describe("playing", () => {
	it("takes every turn, leaves voting to three people, never repeats a reply and never wins", () => {
		let top = 0;
		for (let seed = 1; seed <= 25; seed++) {
			const t = new Table(3, seed);
			t.start();
			const bot = botOf(t).id;
			const said = new Map<string, string>();
			t.play((x) => {
				const m = x.s.match!;
				const { name } = x.s.phase;
				if (name === "game:notes:reveal") {
					const g = m.game as NotesState;
					for (const f of g.fights) {
						expect(f.votes[bot]).toBeUndefined();
						if (f.author === bot) {
							expect(f.note).toBe(
								content.bot.notes_by_problem.find((n) => n.problem === f.problem)!.note,
							);
						}
						if (f.replier === bot) {
							said.set("reply", f.reply!);
						}
					}
					expect(g.picks[bot]).toBeUndefined();
					said.set("building", g.replies.find((r) => r.by === bot)!.text!);
				}
				if (name === "game:packages:open") {
					const g = m.game as PackagesState;
					const box = g.deliveries[g.round].find((b) => b.owner === bot)!;
					const { says_good, says_nasty } = content.packages.find(
						(p) => p.clue === box.clue,
					)!.bot_labels;
					expect([...says_good, ...says_nasty]).toContain(box.label);
				}
				if (name === "game:pets:reveal") {
					const g = m.game as PetsState;
					const p = g.posters[g.poster];
					if (p.artist === bot) {
						expect(p.drawing.length).toBeGreaterThan(5);
					} else if (p.vandal === bot) {
						expect(p.marks.length).toBeGreaterThan(0);
					} else {
						expect(p.picks[bot]).toBeDefined();
					}
				}
				if (m.race) {
					top = Math.max(top, m.race.steps[bot]);
				}
				return false;
			});
			expect(said.size).toBe(2);
			expect(new Set(said.values()).size).toBe(2);
			expect(botOf(t).missed).toBe(0);
			expect(t.ids).toContain(t.s.match!.winner);
		}
		expect(top).toBeLessThanOrEqual(11);
	});

	it("keeps to five words under that rule", () => {
		const t = new Table(3, 4);
		t.s.rule = "fiveWords";
		t.start();
		t.play((x) => x.s.phase.name === "game:notes:vote");
		for (const f of (t.s.match!.game as NotesState).fights) {
			expect(f.note!.split(" ").length).toBeLessThanOrEqual(5);
			expect(f.reply!.split(" ").length).toBeLessThanOrEqual(5);
		}
		expect(botOf(t).missed).toBe(0);
	});

	it("doesn't make people wait once they're all done", () => {
		const t = new Table(3, 4);
		t.start();
		t.until("game:notes:write");
		for (const id of t.ids) {
			t.must(id, { do: "write", text: "Quick" });
		}
		expect(t.s.phase.name).toBe("game:notes:reply");
	});

	it("showers for 5 to 9 seconds, or up to 3 after a knock, and flushes now and then", () => {
		let [showers, flushes] = [0, 0];
		for (let seed = 1; seed <= 40; seed++) {
			const t = new Table(3, seed);
			t.start();
			const bot = botOf(t).id;
			let seen = -1;
			t.play((x) => {
				const g = x.s.match!.game as ShowerState;
				if (x.s.phase.name === "game:shower:results" && g.index !== seen) {
					seen = g.index;
					showers++;
					expect(g.holding).toContain(bot);
					flushes += g.flushes.filter((f) => f.by === bot).length;
					const out = g.exits[bot];
					if (out !== undefined) {
						const stayed = (out - g.startedAt) / 1000;
						const knocked = g.knocked !== null && g.knocked < out;
						const since = knocked ? (out - g.knocked!) / 1000 : stayed;
						expect(since).toBeGreaterThanOrEqual(knocked ? 0.499 : 4.999);
						expect(since).toBeLessThanOrEqual(knocked ? 3.001 : 9.001);
					}
				}
				return x.s.phase.name.startsWith("game:packages");
			});
		}
		expect(showers).toBe(40 * 9);
		expect(flushes).toBeGreaterThan(5);
	});

	it("uses its weapon at the first chance", () => {
		for (let seed = 1; seed <= 10; seed++) {
			const t = new Table(3, seed);
			t.start();
			const bot = botOf(t).id;
			t.play((x) => x.s.match!.index === 2);
			t.s.match!.hunts = [{ hunter: bot, target: t.ids[0] }];
			t.play((x) => x.s.phase.name === "game:packages:open");
			const g = t.s.match!.game as PackagesState;
			const peek = g.peeks[bot];
			expect(peek.round).toBe(0);
			expect(g.hands[0][bot] === peek.box).toBe(peek.good);
		}
	});
});

describe("the elevator", () => {
	const ride = (n: number, a: Id, b: Id, choice?: "hold" | "close"): Ride => ({
		n,
		a,
		b,
		lines: {},
		choices: choice ? { [a]: choice } : {},
		gains: {},
		stake: 2,
		open: choice !== undefined,
	});
	function choose(
		personality: Personality,
		past: Array<Ride>,
		levels: Record<Id, number>,
		seed = 1,
	): string {
		const mind: BotMind = { personality, used: [], plan: null };
		const s = {
			setId: "nyc-apartment",
			phase: { name: "trust:choice" },
			match: {
				index: past.length,
				players: Object.keys(levels),
				levels,
				rides: [...past, ride(past.length, "a", "bot")],
			},
		} as unknown as RoomState;
		return botPlan(s, { now: 0, random: seeded(seed) }, "bot", mind)!.act["choice"] as string;
	}
	const even = { a: 0, b: 0, c: 0, bot: 0 };

	it("mirror copies its neighbor's last ride", () => {
		expect(choose("mirror", [], even)).toBe("hold");
		expect(choose("mirror", [ride(0, "a", "b", "close")], even)).toBe("close");
		expect(choose("mirror", [ride(0, "a", "b", "close"), ride(1, "a", "c", "hold")], even)).toBe(
			"hold",
		);
	});
	it("sore loser closes only from the bottom half", () => {
		expect(choose("soreLoser", [], even)).toBe("hold");
		expect(choose("soreLoser", [], { a: 9, b: 1, c: 1, bot: 5 })).toBe("hold");
		expect(choose("soreLoser", [], { a: 9, b: 7, c: 1, bot: 5 })).toBe("close");
	});
	it("coin flip closes about half the time", () => {
		const n = Array.from({ length: 400 }, (_, i) => choose("coinFlip", [], even, i)).filter(
			(c) => c === "close",
		).length;
		expect(n).toBeGreaterThan(150);
		expect(n).toBeLessThan(250);
	});
	it("coin flip always promises first", () => {
		let promises = 0;
		for (let seed = 1; seed <= 12; seed++) {
			const t = new Table(3, seed);
			t.start();
			const bot = botOf(t);
			bot.bot!.personality = "coinFlip";
			t.play((x) => x.s.phase.name === "trust:reveal");
			const line = t.s.match!.rides.find((r) => r.lines[bot.id] !== undefined)!.lines[bot.id];
			expect(content.elevator_lines[line]).toMatch(/hold|trust|never|slipped|team/);
			promises++;
		}
		expect(promises).toBe(12);
	});
});

describe("what it says and draws", () => {
	it("has a note for every problem, and nothing the strict filter blocks", () => {
		const written = content.bot.notes_by_problem;
		expect(written.map((n) => n.problem).sort()).toEqual([...content.note_problems].sort());
		const notes = [
			...written.map((n) => n.note),
			...content.bot.replies_and_management_replies,
			...content.packages.flatMap((p) => [...p.bot_labels.says_good, ...p.bot_labels.says_nasty]),
			...content.bot.names,
		];
		for (const text of notes) {
			expect(isRude(tidy(text), "strict"), text).toBe(false);
		}
		expect(Math.max(...written.map((n) => n.note.length))).toBeLessThanOrEqual(
			settings.notes.length,
		);
		for (const p of content.packages) {
			for (const label of Object.values(p.bot_labels).flat()) {
				expect(label.length).toBeLessThanOrEqual(settings.packages.length);
			}
		}
	});

	it("only draws what a person could, within the vandal's ink", () => {
		const env = { now: 0, random: seeded(3) };
		for (let i = 0; i < 500; i++) {
			const real = Array.from({ length: 6 }, () => Math.floor(env.random() * 5));
			const { decoy } = makeLineup(env, real);
			for (const colors of [1, 3]) {
				const drawing = sketch(env, real, colors);
				expect(readStrokes(drawing, colors)).toEqual(drawing);
				const under =
					i % 3 === 0 ? [] : i % 3 === 1 ? drawing : [{ c: 0, b: 1, p: [5, 5, 790, 990] }];
				const marks = addFeature(env, { drawing: under, real, decoy }, colors);
				expect(marks.length).toBeGreaterThan(0);
				expect(readStrokes(marks, colors)).toEqual(marks);
				expect(inkUsed(marks)).toBeLessThan(ink * canvas.width * canvas.height);
			}
		}
	});
});
