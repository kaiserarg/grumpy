import { describe, expect, it } from "vite-plus/test";
import { botPlan } from "../src/game/bot.ts";
import { isRude, tidy } from "../src/game/filter.ts";
import { disconnect, humans, join } from "../src/game/room.ts";
import type { RoomState } from "../src/game/room.ts";
import { settings } from "../src/game/settings.ts";
import type { BotMind, Id, Person, Personality, Ride } from "../src/game/types.ts";
import content from "../src/sets/nyc-apartment/content.json" with { type: "json" };
import type { NotesState } from "../src/sets/nyc-apartment/notes.ts";
import type { PackagesState } from "../src/sets/nyc-apartment/packages.ts";
import { inkUsed, makeLineup, readStrokes } from "../src/sets/nyc-apartment/pets.ts";
import type { PetsState } from "../src/sets/nyc-apartment/pets.ts";
import type { ShowerState } from "../src/sets/nyc-apartment/shower.ts";
import { addFeature, sketch } from "../src/sets/nyc-apartment/sketch.ts";
import { seeded, Table } from "./helpers.ts";

const botOf = (t: Table): Person => t.s.people.find((p) => p.bot)!;
const { canvas, ink } = settings.pets;

describe("the seat", () => {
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

	it("doesn't keep a match going for two people", () => {
		const t = new Table(3);
		t.start();
		t.until("game:notes:write");
		t.act(t.ids[2], { do: "leave" });
		expect(t.s.phase.name).toBe("board");
		expect(t.ids.slice(0, 2)).toContain(t.s.match!.winner);
	});

	it("starts a public room 45 seconds after the third person, or 20 after the fourth", () => {
		const t = new Table(3, 1, { visibility: "public" });
		t.wait(44);
		expect(t.s.phase.name).toBe("lobby");
		t.wait(1);
		expect(t.s.phase.name).toBe("pickGames");
		expect(botOf(t)).toBeDefined();

		const four = new Table(3, 1, { visibility: "public" });
		four.wait(10);
		four.add("Fourth");
		four.wait(19);
		expect(four.s.phase.name).toBe("lobby");
		four.wait(1);
		expect(four.s.phase.name).toBe("pickGames");
		expect(botOf(four)).toBeUndefined();
	});

	it("keeps the public countdown when someone refreshes the lobby", () => {
		const t = new Table(3, 1, { visibility: "public" });
		disconnect(t.s, t.env, t.ids[2]);
		expect(t.s.phase.endsAt).toBeNull();
		join(t.s, t.env, { key: "secret-key-3", newKey: "unused" });
		t.wait(45);
		expect(t.s.phase.name).toBe("pickGames");
	});
});

describe("playing", () => {
	it("takes every turn, never votes, never repeats a reply and never wins", () => {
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
