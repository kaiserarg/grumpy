import { describe, expect, it } from "vite-plus/test";
import { disconnect, humans, join, realPlayers, nextAt } from "../src/game/room.ts";
import type { MatchKind } from "../src/game/room.ts";
import { seeded, Table } from "./helpers.ts";

describe("full matches with pretend players", () => {
	for (const kind of ["full", "quick"] as Array<MatchKind>) {
		for (const n of [2, 3, 4, 5, 6, 7, 8]) {
			it(`${kind} match with ${n}`, () => {
				for (let seed = 1; seed <= 4; seed++) {
					const t = new Table(n, seed * 100 + n, { kind });
					t.start();
					t.play();
					const m = t.s.match!;
					expect(m.winner).not.toBeNull();
					expect(m.games).toHaveLength(kind === "quick" ? 2 : n === 2 ? 3 : 4);
					expect(new Set(m.rides.map((r) => r.n)).size).toBe(m.games.length);
					expect(Object.values(m.levels).every((l) => l >= 0)).toBe(true);
					expect(realPlayers(t.s)).toHaveLength(Math.max(4, n));
					expect(t.s.people.every((p) => p.missed === 0)).toBe(true);
				}
			});
		}
	}

	it("takes about 20 minutes when nobody rushes", () => {
		const t = new Table(6, 3);
		const from = t.env.now;
		t.start();
		// Nobody clicks "ready", and everything else uses a fair share of its time.
		t.play(undefined, 0.5);
		const minutes = (t.env.now - from) / 60_000;
		expect(minutes).toBeGreaterThan(5);
		expect(minutes).toBeLessThan(25);
	});
});

it("a restart in the middle of any phase loses nothing", () => {
	const t = new Table(5, 42);
	t.start();
	let lastSeq = -1;
	let phases = 0;
	t.play((x) => {
		if (x.s.phase.seq !== lastSeq) {
			lastSeq = x.s.phase.seq;
			phases++;
			const before = x.ids.map((id) => x.view(id));
			x.s = JSON.parse(JSON.stringify(x.s)) as typeof x.s;
			expect(x.ids.map((id) => x.view(id))).toEqual(before);
		}
		return false;
	});
	expect(phases).toBeGreaterThan(60);
	expect(t.s.match!.winner).not.toBeNull();
});

it("refreshing the page in every phase brings you back to the same place", () => {
	const t = new Table(6, 7);
	t.start();
	let lastSeq = -1;
	t.play((x) => {
		if (x.s.phase.seq !== lastSeq) {
			lastSeq = x.s.phase.seq;
			const id = x.ids[2];
			const before = x.view(id);
			disconnect(x.s, x.env, id);
			const back = join(x.s, x.env, {
				key: x.s.people.find((p) => p.id === id)!.key,
				newKey: "unused",
			});
			expect(back).toMatchObject({ ok: true, id });
			expect(x.view(id)).toEqual(before);
		}
		return false;
	});
	expect(realPlayers(t.s)).toHaveLength(6);
});

describe("dropping out", () => {
	it("survives random leaving, idling, returning and removing", () => {
		for (let seed = 1; seed <= 100; seed++) {
			const chaos = seeded(seed);
			const n = 2 + (seed % 7);
			const t = new Table(n, seed, { kind: seed % 3 ? "full" : "quick" });
			t.start();
			t.play((x) => {
				if (chaos() < 0.01) {
					const people = x.s.people.filter((q) => !q.bot);
					const p = people[Math.floor(chaos() * people.length)];
					const what = chaos();
					if (!p.connected) {
						join(x.s, x.env, { key: p.key, newKey: "unused" });
					} else if (what < 0.4) {
						disconnect(x.s, x.env, p.id);
					} else if (what < 0.6) {
						x.quiet.add(p.id);
					} else if (what < 0.8) {
						x.quiet.delete(p.id);
					} else if (what < 0.9) {
						x.act(p.id, { do: "leave" });
					} else if (x.s.people.length < 12) {
						x.add(`New${x.s.nextId}`);
					}
				}
				return false;
			});
			expect(t.s.phase.name).toBe("board");
			const w = t.s.match!.winner;
			if (w) {
				expect(humans(t.s)).toContain(w);
			}
		}
	});

	it("never counts someone who drew but didn't hand it in as gone", () => {
		const t = new Table(4, 5);
		t.start();
		t.play((x) => x.s.phase.name === "game:pets:draw");
		const strokes = [{ c: 0, b: 0, p: [10, 10, 50, 50] }];
		for (const next of ["game:pets:ruin", "game:pets:find"]) {
			for (const id of t.ids) {
				t.must(id, { do: "draft", strokes });
			}
			t.until(next);
			for (const p of t.s.people) {
				expect(p).toMatchObject({ missed: 0, doorman: null });
			}
		}
	});

	it("goes straight to the board with one person left", () => {
		const t = new Table(4, 5);
		t.start();
		t.until("game:notes:write");
		t.act(t.ids[0], { do: "leave" });
		expect(t.s.phase.name).toBe("game:notes:write");
		t.act(t.ids[1], { do: "leave" });
		expect(t.s.phase.name).not.toBe("board");
		t.act(t.ids[2], { do: "leave" });
		expect(t.s.phase.name).toBe("board");
	});

	it("brings the doorman in after 20 seconds and gives the seat back", () => {
		const t = new Table(5, 5);
		t.start();
		t.until("game:notes:write");
		const id = t.ids[1];
		disconnect(t.s, t.env, id);
		t.wait(19);
		expect(realPlayers(t.s)).toContain(id);
		t.wait(1);
		expect(realPlayers(t.s)).not.toContain(id);
		join(t.s, t.env, { key: "secret-key-2", newKey: "unused" });
		expect(realPlayers(t.s)).toContain(id);
	});

	it("covers someone who misses two turns, and any action gets the seat back", () => {
		const t = new Table(5, 6);
		t.quiet.add(t.ids[4]);
		t.start();
		t.play((x) => x.s.phase.name === "game:notes:vote");
		expect(realPlayers(t.s)).not.toContain(t.ids[4]);
		t.act(t.ids[4], { do: "here" });
		expect(realPlayers(t.s)).toContain(t.ids[4]);
	});

	it("lets a late arrival watch, then play from the next game", () => {
		const t = new Table(4, 8);
		t.start();
		t.until("game:notes:write");
		const late = t.add("Late");
		expect(t.act(late, { do: "write", text: "hi" })).toMatch(/watching/);
		t.play((x) => x.s.match!.index === 1);
		expect(t.s.match!.players).toContain(late);
		const others = t.ids.filter((x) => x !== late).map((x) => t.s.match!.levels[x]);
		expect(t.s.match!.levels[late]).toBe(Math.min(...others));
	});

	it("removes someone on more than half the votes, for good", () => {
		const t = new Table(5, 9);
		t.start();
		t.until("game:notes:write");
		const bad = t.ids[4];
		t.must(t.ids[0], { do: "voteRemove", who: bad });
		t.must(t.ids[1], { do: "voteRemove", who: bad });
		expect(realPlayers(t.s)).toContain(bad);
		t.must(t.ids[2], { do: "voteRemove", who: bad });
		expect(realPlayers(t.s)).not.toContain(bad);
		expect(join(t.s, t.env, { key: "secret-key-5", newKey: "x" })).toMatchObject({ ok: false });
	});
});

describe("rooms", () => {
	it("gives the second Sam an apartment number", () => {
		const t = new Table(0);
		t.add("Sam");
		t.add("sam");
		expect(t.s.people[1].name).toMatch(/^sam [1-6][A-F]$/);
	});

	it("starts a public room 20 seconds after the fourth player, restarting per arrival", () => {
		const t = new Table(4, 1, { visibility: "public" });
		t.wait(15);
		t.add("Fifth");
		t.wait(15);
		expect(t.s.phase.name).toBe("lobby");
		t.wait(5);
		expect(t.s.phase.name).toBe("pickGames");
	});

	it("is private until the host opens it, and can be closed again", () => {
		const t = new Table(4);
		expect(t.s.visibility).toBe("private");
		expect(t.act(t.ids[1], { do: "visibility", to: "public" })).toMatch(/host/);
		t.must(t.ids[0], { do: "visibility", to: "public" });
		t.wait(10);
		t.must(t.ids[0], { do: "visibility", to: "private" });
		t.wait(60);
		expect(t.s.phase.name).toBe("lobby");
		t.start();
		t.must(t.ids[0], { do: "visibility", to: "public" });
		expect(t.s.phase.name).toBe("intro");
	});

	it("blocks starting with too few, and starting by anyone but the host", () => {
		const t = new Table(1);
		expect(t.act(t.ids[0], { do: "start" })).toMatch(/2 to 8/);
		t.add("Two");
		expect(t.act(t.ids[1], { do: "start" })).toMatch(/host/);
		expect(t.act(t.ids[0], { do: "start" })).toBeNull();
	});

	it("only ever asks to be woken on a whole millisecond", () => {
		const t = new Table(4, 3);
		t.onView = (_v, id) => {
			const at = id === null ? nextAt(t.s, t.env) : null;
			expect(at === null || Number.isInteger(at)).toBe(true);
		};
		t.start();
		t.play((x) => x.s.match!.index === 2);
	});

	it("covers something for the room once two people hide it", () => {
		const t = new Table(4);
		t.must(t.ids[0], { do: "chat", text: "hello" });
		t.must(t.ids[1], { do: "hide", target: "chat:1" });
		expect(t.view(t.ids[2]).chat[0].text).toBe("hello");
		expect(t.view(t.ids[1]).hidden).toEqual(["chat:1"]);
		t.must(t.ids[2], { do: "hide", target: "chat:1" });
		expect(t.view(t.ids[0]).chat[0].text).toBeNull();
		expect(t.act(t.ids[0], { do: "hide", target: "constructor" })).toMatch(/nothing/);
	});

	it("plays a rematch under every house rule", () => {
		const t = new Table(5, 11, { kind: "quick" });
		for (const rule of [
			"noPromises",
			"forcedPromises",
			"fiveWords",
			"bigFlush",
			"oneColor",
			"firstRideDouble",
			"sameClue",
			"hideRecords",
			"moreInk",
			"practiceCounts",
		]) {
			t.start();
			t.play();
			t.must(t.s.match!.winner!, { do: "rule", rule });
			t.must(t.ids[0], { do: "again" });
			expect(t.s.rule).toBe(rule);
			t.s.kind = "full";
		}
		t.start();
		t.play();
		expect(t.s.rule).toBeNull();
	});
});
