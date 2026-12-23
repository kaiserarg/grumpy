import type {
	Award,
	Env,
	GameSet,
	Id,
	MatchFacts,
	Moment,
	PromiseLine,
	Question,
	QuestionOption,
} from "../game/types.ts";
import { shuffle } from "../game/util.ts";

/** What every set needs to build its final questions and awards. */

export type Of<K extends Moment["kind"]> = Extract<Moment, { kind: K }>;
export const of = <K extends Moment["kind"]>(facts: MatchFacts, kind: K): Array<Of<K>> =>
	facts.moments.filter((m): m is Of<K> => m.kind === kind);

export function tally(ids: Array<Id>): Map<Id, number> {
	const out = new Map<Id, number>();
	for (const id of ids) {
		out.set(id, (out.get(id) ?? 0) + 1);
	}
	return out;
}
/** The one person with the most, or null when it's a tie or nobody has any. */
export function only(counts: Map<Id, number>): Id | null {
	const top = Math.max(0, ...counts.values());
	const first = [...counts].filter(([, n]) => n === top && n > 0);
	return first.length === 1 ? first[0][0] : null;
}
export const best = <T>(items: Array<T>, score: (item: T) => number): T | undefined =>
	items.filter((i) => score(i) > 0).sort((a, b) => score(b) - score(a))[0];

export const plain = (text: string): string =>
	text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");
/** Lines that two people wrote the same way have two right answers, so they're left out. */
export const unique = <T extends { text: string; by: Id }>(all: Array<T>): Array<T> =>
	all.filter(
		(l) =>
			plain(l.text) !== "" && !all.some((o) => o.by !== l.by && plain(o.text) === plain(l.text)),
	);

/** Things by someone still playing that the room hasn't covered. */
export const allowed =
	(facts: MatchFacts) =>
	(m: { by: Id; target?: string }): boolean =>
		!facts.isDoorman(m.by) && !(m.target && facts.covered(m.target));

/** Collects questions, and leaves out any that can't be asked. */
export function asker(facts: MatchFacts, env: Env) {
	const out: Array<Question> = [];
	const people = facts.players.filter((id) => !facts.isDoorman(id));
	const usable = (id: Id | null): id is Id => id !== null && people.includes(id);

	/** The answer is a player. `not` is someone it obviously isn't. */
	const who = (
		kind: string,
		text: string,
		about: Id | null,
		extra: Partial<Question> = {},
		not?: Id,
	): void => {
		const options = people.filter((id) => id !== not);
		if (!usable(about) || options.length < 2) {
			return;
		}
		out.push({
			kind,
			text,
			about,
			options: options.map((player) => ({ player })),
			answer: options.indexOf(about),
			...extra,
		});
	};
	const list = (
		kind: string,
		text: string,
		about: Id,
		options: Array<QuestionOption>,
		isRight: (o: QuestionOption) => boolean,
		extra: Partial<Question> = {},
	): void => {
		if (!usable(about)) {
			return;
		}
		const mixed = shuffle(env, options);
		out.push({ kind, text, about, options: mixed, answer: mixed.findIndex(isRight), ...extra });
	};
	/** Only when they betrayed exactly one person, and that person is still here. */
	const doors = (ask: (closer: string) => string): void => {
		for (const id of people) {
			const victims = new Set(
				facts.rides.flatMap((r) => {
					const other = r.a === id ? r.b : r.b === id ? r.a : null;
					return other && r.choices[id] === "close" ? [other] : [];
				}),
			);
			const [victim] = victims;
			if (victims.size === 1 && usable(victim ?? null)) {
				list(
					"door",
					ask(facts.name(id)),
					id,
					people.filter((p) => p !== id).map((player) => ({ player })),
					(o) => "player" in o && o.player === victim,
				);
			}
		}
	};
	/** Only games with a single winner. */
	const wins = (games: GameSet["games"]): void => {
		for (const g of games) {
			const winners = of(facts, "won").filter((w) => w.game === g.id);
			if (winners.length === 1) {
				who("won", `Who won ${g.name}?`, winners[0].by);
			}
		}
	};
	const done = (): Array<Question> =>
		out.filter((q) => q.answer >= 0 && !(q.target && facts.covered(q.target)));
	return { who, list, doors, wins, done };
}

export function biggestBetrayal(facts: MatchFacts, lines: Array<PromiseLine>): Array<Award> {
	const worst = best(
		facts.rides.flatMap((r) =>
			[r.a, r.b].flatMap((id) => {
				if (!id || facts.isDoorman(id) || r.choices[id] !== "close") {
					return [];
				}
				const line = r.lines[id];
				const said = line === undefined ? undefined : lines[line];
				return said?.promise ? [{ who: id, text: said.text, stake: r.stake }] : [];
			}),
		),
		(b) => b.stake,
	);
	return worst ? [{ title: "Biggest Betrayal", who: worst.who, text: worst.text }] : [];
}

export function longestHunt(facts: MatchFacts): Array<Award> {
	const taken = new Map<Id, number>();
	for (const h of of(facts, "hunt")) {
		if (!facts.isDoorman(h.by)) {
			taken.set(h.by, (taken.get(h.by) ?? 0) + h.levels);
		}
	}
	const top = best([...taken], ([, n]) => n);
	return top ? [{ title: "Longest Hunt", who: top[0], amount: top[1] }] : [];
}
