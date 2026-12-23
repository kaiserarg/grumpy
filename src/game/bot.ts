import type { RoomState } from "./room.ts";
import { settings } from "./settings.ts";
import { getSet } from "../sets/index.ts";
import type { BotMind, BotPlan, Choice, Env, Id, Personality } from "./types.ts";
import { between, int, pick } from "./util.ts";

const B = settings.bot;

export const personalities: Array<Personality> = ["mirror", "soreLoser", "coinFlip"];

/** What the bot does between games. Each game plans its own moves. */
export function botPlan(s: RoomState, env: Env, id: Id, mind: BotMind): BotPlan | null {
	const m = s.match!;
	const think = () => between(env, B.think);
	const ride = m.rides.find((r) => r.n === m.index && r.b && (r.a === id || r.b === id));
	switch (s.phase.name) {
		case "trust:promise": {
			if (!ride || ride.lines[id] !== undefined) {
				return null;
			}
			const lines = getSet(s.setId).promiseLines.flatMap((l, i) =>
				l.promise || mind.personality !== "coinFlip" ? [i] : [],
			);
			return { in: think(), act: { do: "promise", line: pick(env, lines) } };
		}
		case "trust:choice":
			return ride && !ride.choices[id]
				? {
						in: think(),
						act: { do: "door", choice: door(s, env, id, ride.a === id ? ride.b! : ride.a, mind) },
					}
				: null;
		case "race:question": {
			const race = m.race!;
			const q = race.question!;
			if (race.answers[id]) {
				return null;
			}
			if (q.about === id) {
				return { in: think(), act: { do: "answer", bet: env.random() < B.race.right } };
			}
			const wrong = (q.answer + 1 + int(env, q.options.length - 1)) % q.options.length;
			return {
				in: think(),
				act: {
					do: "answer",
					pick: env.random() < B.race.right ? q.answer : wrong,
					run: env.random() < B.race.run,
				},
			};
		}
		default:
			return null;
	}
}

function door(s: RoomState, env: Env, id: Id, partner: Id, mind: BotMind): Choice {
	const m = s.match!;
	switch (mind.personality) {
		case "mirror":
			return m.rides.findLast((r) => r.open && r.choices[partner])?.choices[partner] ?? "hold";
		case "soreLoser": {
			const above = m.players.filter((p) => m.levels[p] > m.levels[id]).length;
			return above >= m.players.length / 2 ? "close" : "hold";
		}
		case "coinFlip":
			return env.random() < B.lies ? "close" : "hold";
	}
}
