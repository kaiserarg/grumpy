import { settings } from "./settings.ts";
import type { Env, Hunt, Id, Question } from "./types.ts";
import { isInt, pick } from "./util.ts";

const S = settings.race;

export interface RaceAnswer {
	pick?: number;
	run?: boolean;
	bet?: boolean;
}

export interface Race {
	steps: Record<Id, number>;
	pool: Array<Question>;
	asked: Record<Id, number>;
	number: number;
	question: Question | null;
	answers: Record<Id, RaceAnswer>;
	/** Betrayed on the last ride: one shove each, on question 1. */
	shoves: Array<Hunt>;
	moves: Record<Id, { from: number; to: number; right: boolean | null }>;
	shoved: Array<Id>;
	mostRight: boolean;
}

export function startSteps(levels: Record<Id, number>, ids: Array<Id>): Record<Id, number> {
	const lead = Math.max(...ids.map((id) => levels[id] ?? 0));
	return Object.fromEntries(
		ids.map((id) => [
			id,
			Math.max(0, S.leaderStart - Math.ceil((lead - (levels[id] ?? 0)) / S.levelsPerStep)),
		]),
	);
}

export function startRace(
	levels: Record<Id, number>,
	ids: Array<Id>,
	pool: Array<Question>,
	shoves: Array<Hunt>,
): Race {
	return {
		steps: startSteps(levels, ids),
		pool,
		asked: {},
		number: 0,
		question: null,
		answers: {},
		shoves,
		moves: {},
		shoved: [],
		mostRight: false,
	};
}

/** Picks the next question, taking turns over who it's about. False when there is none. */
export function nextQuestion(env: Env, race: Race, usable: (q: Question) => boolean): boolean {
	const pool = race.pool.filter(usable);
	if (race.number >= S.maxQuestions || pool.length === 0) {
		return false;
	}
	const least = Math.min(...pool.map((q) => race.asked[q.about] ?? 0));
	const about = pick(env, [
		...new Set(pool.filter((q) => (race.asked[q.about] ?? 0) === least).map((q) => q.about)),
	]);
	const mine = pool.filter((q) => q.about === about);
	// Pick a kind first, so someone with many notes still gets a mix.
	const kind = pick(env, [...new Set(mine.map((q) => q.kind))]);
	const question = pick(
		env,
		mine.filter((q) => q.kind === kind),
	);
	race.pool = race.pool.filter((q) => q !== question);
	race.asked[about] = (race.asked[about] ?? 0) + 1;
	race.number++;
	race.question = question;
	race.answers = {};
	race.moves = {};
	race.shoved = [];
	return true;
}

export function answer(race: Race, id: Id, a: Record<string, unknown>): string | null {
	const q = race.question;
	if (!q) {
		return "There's no question yet.";
	}
	if (id === q.about) {
		if (typeof a["bet"] !== "boolean") {
			return "This one's about you. Bet yes or no.";
		}
		race.answers[id] = { bet: a["bet"] };
		return null;
	}
	const now = { ...race.answers[id] };
	if (a["pick"] !== undefined) {
		if (!isInt(a["pick"], 0, q.options.length - 1)) {
			return "Pick an answer.";
		}
		now.pick = a["pick"];
	}
	if (typeof a["run"] === "boolean") {
		now.run = a["run"];
	}
	race.answers[id] = now;
	return null;
}

export const answered = (race: Race, id: Id): boolean => {
	const a = race.answers[id];
	return a?.bet !== undefined || (a?.pick !== undefined && a.run !== undefined);
};

/** Moves everyone at once. A bot stops one step short, so only a person can win. */
export function moveAll(
	race: Race,
	ids: Array<Id>,
	isBot: (id: Id) => boolean = () => false,
): void {
	const q = race.question!;
	const others = ids.filter((id) => id !== q.about);
	const isRight = (id: Id) => race.answers[id]?.pick === q.answer;
	race.mostRight = others.filter(isRight).length > others.length / 2;
	const clamp = (id: Id, n: number) => Math.max(0, Math.min(isBot(id) ? S.goal - 1 : S.goal, n));
	const won = new Set<Id>();
	for (const id of ids) {
		const from = race.steps[id] ?? 0;
		const a = race.answers[id];
		let by = 0;
		let right: boolean | null = null;
		if (id === q.about) {
			if (a?.bet !== undefined) {
				right = a.bet === race.mostRight;
				by = right ? S.bet : 0;
			}
		} else if (a?.pick !== undefined) {
			right = isRight(id);
			by = a.run ? (right ? S.run : -S.run) : right ? S.walk : 0;
		}
		if (right) {
			won.add(id);
		}
		race.steps[id] = clamp(id, from + by);
		race.moves[id] = { from, to: race.steps[id], right };
	}
	if (race.number === 1) {
		for (const s of race.shoves) {
			if (!won.has(s.hunter) || !ids.includes(s.target)) {
				continue;
			}
			race.steps[s.target] = clamp(s.target, race.steps[s.target] - S.shove);
			race.moves[s.target].to = race.steps[s.target]!;
			race.shoved.push(s.target);
		}
	}
}

export const raceOver = (race: Race, ids: Array<Id>): boolean =>
	race.number >= S.maxQuestions || ids.some((id) => race.steps[id] >= S.goal);

/** Highest step, then most levels, then a coin flip. */
export function winner(
	env: Env,
	ids: Array<Id>,
	steps: Record<Id, number> | null,
	levels: Record<Id, number>,
): Id | null {
	if (ids.length === 0) {
		return null;
	}
	const key = (id: Id) => (steps?.[id] ?? 0) * 1e6 + (levels[id] ?? 0);
	const top = Math.max(...ids.map(key));
	return pick(
		env,
		ids.filter((id) => key(id) === top),
	);
}
