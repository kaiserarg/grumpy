import { settings } from "../game/settings.ts";
import type { Action, MapLine, Stroke } from "../game/types.ts";
import type { RoomView } from "../game/view.ts";
import { snap } from "../sets/nyc-subway/map-rules.ts";

/**
 * A pretend player that only knows what its own browser would know. Used by the
 * tests and by `npm run bots`, which fills a room so one person can try it.
 * Returns what to do right now, or null when it has nothing to add.
 */
export function botAction(v: RoomView, random: () => number, now: number): Action | null {
	const you = v.you;
	const s = v.stage as Record<string, any>;
	const name = v.phase.name;
	const chance = (p: number) => random() < p;
	const n = (max: number) => Math.floor(random() * max);
	const one = <T>(list: Array<T>): T => list[n(list.length)];
	if (you === null || v.people.find((p) => p.id === you)?.watching) {
		return null;
	}
	const locked = v.locked?.includes(you) ?? false;
	const words = [
		"my",
		"soup",
		"called",
		"the",
		"super",
		"again",
		"pigeon",
		"rent",
		"please",
		"stairs",
		"tuba",
	];
	const line = (count = 5) => Array.from({ length: count }, () => one(words)).join(" ");
	const scribble = (count: number, length: number): Array<Stroke> =>
		Array.from({ length: count }, () => {
			const p: Array<number> = [];
			let [x, y] = [150 + n(500), 150 + n(700)];
			for (let i = 0; i < length; i++) {
				p.push(x, y);
				x = Math.max(0, Math.min(settings.pets.canvas.width, x + n(81) - 40));
				y = Math.max(0, Math.min(settings.pets.canvas.height, y + n(81) - 40));
			}
			return { c: n(s["colors"] ?? 1), b: 0, p };
		});
	const tracks = (count: number): Array<MapLine> =>
		Array.from({ length: 1 + n(count) }, (_, c) => {
			const { grid } = settings.maps;
			const p: MapLine["p"] = [[n(grid.width), n(grid.height)]];
			while (p.length < 2 + n(6)) {
				p.push(snap(p.at(-1)!, [n(grid.width), n(grid.height)]));
			}
			return { c, p };
		});

	switch (name) {
		case "pickGames":
			return locked
				? null
				: {
						do: "pickGames",
						games: [...(s["choices"] as Array<number>)].sort(() => random() - 0.5).slice(0, 2),
					};
		case "intro":
			return locked ? null : { do: "ready" };
		case "trust:promise":
			return locked || !s["partner"] ? null : { do: "promise", line: n(12) };
		case "trust:choice":
			return locked || !s["partner"]
				? null
				: { do: "door", choice: chance(0.5) ? "hold" : "close" };
		case "race:question": {
			if (locked) {
				return null;
			}
			if (s["question"].about === you) {
				return { do: "answer", bet: chance(0.5) };
			}
			return { do: "answer", pick: n(s["question"].options.length), run: chance(0.3) };
		}
		case "game:notes:write":
		case "game:notes:reply":
		case "game:notes:building":
			return locked ? null : { do: "write", text: line() };
		case "game:notes:vote": {
			const open = s["fights"].find((f: any) => !f.mine && !f.vote);
			return open ? { do: "vote", fight: open.i, side: chance(0.5) ? "note" : "reply" } : null;
		}
		case "game:notes:pick": {
			if (locked) {
				return null;
			}
			const options = s["replies"].filter((r: any) => !r.mine).map((r: any) => r.i as number);
			return { do: "pick", picks: options.sort(() => random() - 0.5).slice(0, s["picks"]) };
		}
		case "game:shower:ready":
			return locked ? null : { do: "hold" };
		case "game:shower:run": {
			if (s["inside"].includes(you)) {
				const seconds = (now - s["startedAt"]) / 1000;
				return chance(s["knocked"] ? 0.2 : seconds / 60) ? { do: "release", at: now } : null;
			}
			return s["canFlush"] && chance(0.03) ? { do: "flush" } : null;
		}
		case "game:packages:label":
			return locked ? null : { do: "label", text: line(4) };
		case "game:packages:steal": {
			if (s["canPeek"] && chance(0.5)) {
				return { do: "peek" };
			}
			if (locked && !chance(0.02)) {
				return null;
			}
			return {
				do: "take",
				box: one(s["boxes"].filter((b: any) => b.owner !== you) as Array<{ i: number }>).i,
			};
		}
		case "game:pets:draw":
			return s["finished"] ? null : { do: "finish", strokes: scribble(6, 12) };
		case "game:pets:ruin":
			return s["finished"] || !s["job"] ? null : { do: "finish", strokes: scribble(2, 6) };
		case "game:pets:find":
			return s["role"] || s["picked"] !== null ? null : { do: "pick", pet: n(6) };
		case "game:sorry-to-interrupt:pack":
			if (s["extra"] && s["extra"].text === null && chance(0.5)) {
				return { do: "packFor", text: line(3) };
			}
			return s["text"] === null ? { do: "pack", text: line(3) } : null;
		case "game:sorry-to-interrupt:pitch":
		case "game:sorry-to-interrupt:salePitch":
			return locked ? null : { do: "pitch", text: line() };
		case "game:sorry-to-interrupt:tip":
		case "game:sorry-to-interrupt:saleTip": {
			const pitches = s["pitches"] as Array<{ mine: boolean; tip: number }>;
			const coins = pitches.map((p) => p.tip);
			if (coins.reduce((a, b) => a + b, 0) >= s["coins"]) {
				return null;
			}
			const others = pitches.flatMap((p, i) => (p.mine ? [] : [i]));
			coins[one(others)]++;
			return { do: "tip", coins };
		}
		case "game:someones-sitting-there:stand":
			if (s["canCut"] && chance(0.3)) {
				return { do: "cut" };
			}
			return locked && !chance(0.01) ? null : { do: "stand", seat: n(s["strangers"].length) };
		case "game:someones-sitting-there:grandma":
			if (locked) {
				return null;
			}
			return (s["sitters"] as Array<string>).includes(you)
				? { do: "sleep", on: chance(0.5) }
				: { do: "point", who: one(s["sitters"] as Array<string>) };
		case "game:wrong-train:explain":
		case "game:wrong-train:follow": {
			if (s["canPeek"] && chance(0.3)) {
				return { do: "peek" };
			}
			if (name.endsWith("explain")) {
				return locked ? null : { do: "explain", text: line(4) };
			}
			if (chance(0.02)) {
				return { do: "say", line: n(s["lines"].length) };
			}
			const others = (s["riders"] as Array<{ id: string }>).filter((r) => r.id !== you);
			return locked && !chance(0.02) ? null : { do: "follow", who: one(others).id };
		}
		case "game:not-to-scale:draw":
			return s["finished"] ? null : { do: "finish", lines: tracks(s["most"]) };
		case "game:not-to-scale:rename": {
			const job = (s["jobs"] as Array<{ i: number; text: string | null }>).find(
				(j) => j.text === null,
			);
			return job ? { do: "rename", map: job.i, text: line(6).slice(0, 40) } : null;
		}
		case "game:not-to-scale:read": {
			if (s["role"] === "artist" || s["picked"] !== null) {
				return null;
			}
			const titles = (s["titles"] as Array<{ k: number; mine: boolean }>).filter((t) => !t.mine);
			return { do: "pick", title: one(titles).k };
		}
		default:
			return null;
	}
}

export const botNames: Array<string> = [
	"Dana",
	"Sam",
	"Jo",
	"Priya",
	"Marcus",
	"Bea",
	"Otis",
	"Lin",
];
