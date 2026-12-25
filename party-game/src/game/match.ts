import type { Race } from "./race.ts";
import { settings } from "./settings.ts";
import type { Choice, Env, Hunt, Id, Moment, Ride } from "./types.ts";
import { places, shuffle } from "./util.ts";

/** Levels for a place. 1 is first. */
export const climbFor = (place: number): number =>
	settings.climb.byPlace[place - 1] ?? settings.climb.rest;

/** Places with the doorman always behind every real player. */
export function placesWithDoorman(
	scores: Record<Id, number>,
	isDoorman: (id: Id) => boolean,
): Record<Id, number> {
	const entries = Object.entries(scores);
	const real = entries.filter(([id]) => !isDoorman(id));
	const out = places(Object.fromEntries(real));
	for (const [id] of entries) {
		if (isDoorman(id)) {
			out[id] = real.length + 1;
		}
	}
	return out;
}

/**
 * Everyone climbs by place first, then all hunts settle at once.
 * Changes `levels` and returns what each hunter took.
 */
export function climb(
	levels: Record<Id, number>,
	place: Record<Id, number>,
	hunts: Array<Hunt>,
	isDoorman: (id: Id) => boolean,
): { climbed: Record<Id, number>; taken: Array<{ hunter: Id; target: Id; levels: number }> } {
	const climbed: Record<Id, number> = {};
	for (const [id, p] of Object.entries(place)) {
		climbed[id] = climbFor(p);
		levels[id] = (levels[id] ?? 0) + climbed[id];
	}
	const after = { ...levels };
	const taken = hunts
		.filter((h) => !isDoorman(h.hunter) && !isDoorman(h.target))
		.map((h) => ({
			...h,
			levels:
				(place[h.hunter] ?? Infinity) < (place[h.target] ?? 0)
					? Math.min(settings.hunt.steal, after[h.target] ?? 0)
					: 0,
		}));
	for (const t of taken) {
		levels[t.target] = Math.max(0, levels[t.target] - t.levels);
		levels[t.hunter] += t.levels;
	}
	return { climbed, taken };
}

export function isDoubleRide(n: number, last: boolean, rule: string | null): boolean {
	return last || (n === 0 && rule === "firstRideDouble");
}

/**
 * Pairs everyone up, avoiding pairs that have already ridden together.
 * `together` always share a ride.
 */
export function pairUp(
	env: Env,
	players: Array<Id>,
	levels: Record<Id, number>,
	past: Array<Ride>,
	n: number,
	stake: number,
	isDoorman: (id: Id) => boolean,
	together: Array<Id> = [],
): Array<Ride> {
	const ride = (a: Id, b: Id | null): Ride => ({
		n,
		a,
		b,
		lines: {},
		choices: {},
		gains: {},
		stake,
		open: false,
	});
	let rest = shuffle(env, players);
	const out: Array<Ride> = [];
	if (together.length === 2) {
		out.push(ride(together[0], together[1]));
		rest = rest.filter((id) => !together.includes(id));
	}
	if (rest.length % 2 === 1) {
		const alone = new Set(past.filter((r) => r.b === null).map((r) => r.a));
		const fresh = rest.filter((id) => !alone.has(id));
		const pool = fresh.length > 0 ? fresh : rest;
		const real = pool.filter((id) => !isDoorman(id));
		const lowest = (real.length > 0 ? real : pool).reduce((a, b) =>
			levels[b] < levels[a] ? b : a,
		);
		rest = rest.filter((id) => id !== lowest);
		out.push(ride(lowest, null));
	}
	const met = (a: Id, b: Id) =>
		past.filter((r) => (r.a === a && r.b === b) || (r.a === b && r.b === a)).length;
	let best: Array<Id> = rest;
	let bestCost = Infinity;
	for (let i = 0; i < 200 && bestCost > 0; i++) {
		const order = shuffle(env, rest);
		let cost = 0;
		for (let k = 0; k < order.length; k += 2) {
			cost += met(order[k], order[k + 1]);
		}
		if (cost < bestCost) {
			[best, bestCost] = [order, cost];
		}
	}
	for (let k = 0; k < best.length; k += 2) {
		out.push(ride(best[k], best[k + 1]));
	}
	return out;
}

/** Opens the doors. Fills in choices and gains, and returns who hunts whom. */
export function openDoors(
	rides: Array<Ride>,
	times: number,
	isDoorman: (id: Id) => boolean,
): Array<Hunt> {
	const T = settings.trust;
	const hunts: Array<Hunt> = [];
	for (const r of rides) {
		r.open = true;
		if (r.b === null) {
			r.gains[r.a] = T.alone * times;
			continue;
		}
		const choice = (id: Id): Choice => (isDoorman(id) ? "hold" : (r.choices[id] ?? "hold"));
		const [a, b] = [r.a, r.b];
		r.choices = { [a]: choice(a), [b]: choice(b) };
		if (r.choices[a] === "hold" && r.choices[b] === "hold") {
			r.gains = { [a]: T.bothHold * times, [b]: T.bothHold * times };
		} else if (r.choices[a] === "close" && r.choices[b] === "close") {
			r.gains = { [a]: T.bothClose, [b]: T.bothClose };
		} else {
			const [closer, holder] = r.choices[a] === "close" ? [a, b] : [b, a];
			const onDoorman = isDoorman(holder);
			r.gains = { [closer]: (onDoorman ? T.onDoorman : T.betray) * times, [holder]: 0 };
			if (!onDoorman) {
				hunts.push({ hunter: holder, target: closer });
			}
		}
	}
	return hunts;
}

export interface Match {
	/** The set's announcements in the order they'll be made. */
	said?: Array<string>;
	players: Array<Id>;
	/** Indexes into the set's games, in play order. */
	games: Array<number>;
	index: number;
	levels: Record<Id, number>;
	hunts: Array<Hunt>;
	rides: Array<Ride>;
	moments: Array<Moment>;
	/** State of the game being played. */
	game: unknown;
	votes: Record<Id, Array<number>>;
	ready: Array<Id>;
	result: {
		scores: Record<Id, number>;
		places: Record<Id, number>;
		climbed: Record<Id, number>;
		taken: Array<{ hunter: Id; target: Id; levels: number }>;
	} | null;
	race: Race | null;
	winner: Id | null;
}
