import { describe, expect, it } from "vite-plus/test";
import { disconnect, humans, join, realPlayers } from "../src/game/room.ts";
import type { MatchKind } from "../src/game/room.ts";
import subway from "../src/sets/nyc-subway/index.ts";
import { seeded, Table } from "./helpers.ts";

const { id: set, houseRules } = subway;

describe("picking a set", () => {
	it("is the host's choice, in the lobby, and drops a house rule the set doesn't have", () => {
		const t = new Table(4);
		expect(t.view(null).setId).toBe("nyc-apartment");
		expect(t.act(t.ids[1], { do: "set", set })).toMatch(/host/);
		for (const bad of ["nowhere", "constructor", "__proto__", 3, null]) {
			expect(t.act(t.ids[0], { do: "set", set: bad })).toMatch(/Pick a set/);
		}
		t.s.rule = "moreInk";
		t.must(t.ids[0], { do: "set", set });
		expect(t.s.rule).toBeNull();
		t.s.rule = "hideRecords";
		t.must(t.ids[0], { do: "set", set: "nyc-apartment" });
		expect(t.s.rule).toBe("hideRecords");
		t.start();
		expect(t.act(t.ids[0], { do: "set", set })).toMatch(/host/);
	});
});

describe("full subway matches with pretend players", () => {
	for (const kind of ["full", "quick"] as Array<MatchKind>) {
		for (const n of [2, 3, 4, 5, 6, 7, 8]) {
			it(`${kind} match with ${n}`, () => {
				for (let seed = 1; seed <= 4; seed++) {
					const t = new Table(n, seed * 100 + n, { kind, set });
					t.start();
					const heard: Array<string> = [];
					t.play((x) => {
						const line = x.view(null).stage["announcement"] as string | undefined;
						if (line && heard.at(-1) !== line) {
							heard.push(line);
						}
						return false;
					});
					const m = t.s.match!;
					expect(m.winner).not.toBeNull();
					expect(m.games).toHaveLength(kind === "quick" ? 2 : n === 2 ? 3 : 4);
					expect(realPlayers(t.s)).toHaveLength(Math.max(4, n));
					expect(Object.values(m.levels).every((l) => l >= 0)).toBe(true);
					expect(t.s.people.every((p) => p.missed === 0)).toBe(true);
					expect(new Set(heard).size).toBe(m.games.length);
				}
			});
		}
	}

	it("plays under every house rule", () => {
		expect(houseRules).toHaveLength(10);
		for (const [i, rule] of houseRules.map((r) => r.id).entries()) {
			const t = new Table(4 + (i % 3), 70 + i, { set });
			t.s.rule = rule;
			t.start();
			t.play();
			expect(t.s.match!.winner).not.toBeNull();
		}
	});
});

it("survives random leaving, idling, returning and removing", () => {
	for (let seed = 1; seed <= 60; seed++) {
		const chaos = seeded(seed);
		const t = new Table(2 + (seed % 7), seed, { kind: seed % 3 ? "full" : "quick", set });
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

it("a restart or a refresh in any phase loses nothing", () => {
	const t = new Table(6, 42, { set });
	t.start();
	let lastSeq = -1;
	t.play((x) => {
		if (x.s.phase.seq !== lastSeq) {
			lastSeq = x.s.phase.seq;
			const before = x.ids.map((id) => x.view(id));
			x.s = JSON.parse(JSON.stringify(x.s)) as typeof x.s;
			expect(x.ids.map((id) => x.view(id))).toEqual(before);
			const id = x.ids[2];
			disconnect(x.s, x.env, id);
			join(x.s, x.env, { key: x.s.people.find((p) => p.id === id)!.key, newKey: "unused" });
			expect(x.view(id)).toEqual(before[2]);
		}
		return false;
	});
	expect(t.s.match!.winner).not.toBeNull();
});
