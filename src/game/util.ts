import { settings } from "./settings.ts";
import type { Env, GameContext, Id } from "./types.ts";

/** Scores keep one decimal. */
export const round1 = (n: number): number => Math.round(n * 10) / 10;

export const int = (env: Env, n: number): number => Math.floor(env.random() * n);
export const range = (env: Env, lo: number, hi: number): number => lo + env.random() * (hi - lo);
/** A random number from a `[from, to]` setting. */
export const between = (env: Env, [lo, hi]: Array<number>): number => range(env, lo, hi);

export function pick<T>(env: Env, list: ReadonlyArray<T>): T {
	const item = list[int(env, list.length)];
	if (item === undefined) {
		throw new Error("pick from an empty list");
	}
	return item;
}

export function shuffle<T>(env: Env, list: ReadonlyArray<T>): Array<T> {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = int(env, i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

/**
 * Gives everyone someone else's thing, so that `result[giver] = owner`.
 * `fixed` pairs are kept, which is how a hunter gets their target. As many of
 * the other pairs as possible are ones that `good` likes.
 */
export function assignOthers(
	env: Env,
	ids: ReadonlyArray<Id>,
	fixed: ReadonlyArray<{ from: Id; to: Id }> = [],
	good: (from: Id, to: Id) => boolean = () => true,
): Record<Id, Id> {
	const usable = fixed.filter((f) => ids.includes(f.from) && ids.includes(f.to));
	const from = ids.filter((id) => !usable.some((f) => f.from === id));
	const to = ids.filter((id) => !usable.some((f) => f.to === id));
	let best: Array<Id> | null = null;
	let most = -1;
	for (let tries = 0; tries < 500 && most < from.length; tries++) {
		const mixed = shuffle(env, to);
		const liked = from.filter((id, i) => good(id, mixed[i])).length;
		if (liked > most && from.every((id, i) => mixed[i] !== id)) {
			[best, most] = [mixed, liked];
		}
	}
	if (best) {
		return Object.fromEntries([
			...usable.map((f) => [f.from, f.to] as const),
			...from.map((id, i) => [id, best[i]] as const),
		]);
	}
	// Only reachable when the fixed pairs leave no answer. Drop them.
	if (usable.length > 0) {
		return assignOthers(env, ids, [], good);
	}
	throw new Error("assignOthers needs at least two people");
}

/** Places from 1st, where ties share the better place and skip the next. */
export function places(scores: Record<Id, number>): Record<Id, number> {
	const all = Object.values(scores);
	return Object.fromEntries(
		Object.entries(scores).map(([id, s]) => [id, 1 + all.filter((x) => x > s).length]),
	);
}

export const isInt = (v: unknown, lo: number, hi: number): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** Bots help judge when there aren't enough people to. Seats only change between games. */
export const botsJudge = (ctx: GameContext): boolean =>
	ctx.players.filter((id) => !ctx.isBot(id)).length < settings.bot.judgeBelow;
