import { settings } from "../../game/settings.ts";
import type { Env, GameContext, GameModule, Id, Moment, Pending } from "../../game/types.ts";
import { between, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };

const S = settings.trains;
/** "Jury duty" in the middle of a sentence. Names like "Coney Island" stay as they are. */
const midSentence = (place: string): string =>
	/^\p{Lu}\S* \p{Lu}/u.test(place) ? place : place[0].toLowerCase() + place.slice(1);
const NO_EXCUSE = "(looks away)";

type Side = 0 | 1;
const other = (side: Side): Side => (side === 0 ? 1 : 0);

interface Bag {
	thing: string;
	/** The train it suits. Never sent to a browser. */
	leans: Side;
	/** Ready-made excuses for each train. */
	explains: [string, string];
}

interface Rider {
	side: Side;
	bag: Bag;
	excuse: string | null;
	byConductor: boolean;
	follows: Id | null;
	/** The quick line they're saying. */
	says: number | null;
}

interface TrainRide {
	places: [string, string];
	riders: Record<Id, Rider>;
	/** In a random order. */
	order: Array<Id>;
}

export interface TrainsState {
	step: "start" | "ticket" | "explain" | "follow" | "doors";
	ride: number;
	rides: Array<TrainRide>;
	peeks: Record<Id, { ride: number; who: Id; side: Side }>;
	gains: Record<Id, number>;
	totals: Record<Id, number>;
	past: Array<Moment>;
}

/** Two sides as even as they get. With an odd number, people take turns on the smaller one. */
export function dealSides(env: Env, players: ReadonlyArray<Id>): Array<Record<Id, Side>> {
	const small: Record<Id, number> = Object.fromEntries(players.map((id) => [id, 0]));
	return S.rideTimes.map(() => {
		const order = shuffle(env, players).sort((a, b) =>
			players.length % 2 ? small[a] - small[b] : 0,
		);
		const few = order.slice(0, Math.floor(players.length / 2));
		const side: Side = env.random() < 0.5 ? 0 : 1;
		for (const id of few) {
			small[id]++;
		}
		return Object.fromEntries(players.map((id) => [id, few.includes(id) ? side : other(side)]));
	});
}

function dealBags(
	ctx: GameContext,
	trip: (typeof content.trips)[number],
	sides: Record<Id, Side>,
): Record<Id, Bag> {
	const read = (list: typeof trip.leans_first, leans: Side) =>
		shuffle(ctx, list).map((t): Bag => ({
			thing: t.thing,
			leans,
			explains: [t.explain_first, t.explain_second],
		}));
	const bags = [read(trip.leans_first, 0), read(trip.leans_second, 1)];
	if (ctx.rule === "sameBag") {
		const [bag] = pick(ctx, bags);
		return Object.fromEntries(ctx.players.map((id) => [id, bag]));
	}
	const liars = new Set<Id>();
	if (ctx.rule !== "honestBags") {
		const order = shuffle(ctx, ctx.players);
		if (order.length < S.misleading.from) {
			for (const id of order.slice(0, S.misleading.few)) {
				liars.add(id);
			}
		} else {
			// One from each side in turn, so neither train gives itself away.
			for (let i = 0; i < S.misleading.many; i++) {
				const id = order.find((x) => sides[x] === i % 2 && !liars.has(x));
				if (id) {
					liars.add(id);
				}
			}
		}
	}
	return Object.fromEntries(
		ctx.players.map((id) => {
			const from = liars.has(id) ? other(sides[id]) : sides[id];
			// A list can only run out if the settings ask for more misleading things.
			return [id, bags[from].pop() ?? bags[other(from)].pop()!];
		}),
	);
}

const current = (s: TrainsState): TrainRide => s.rides[s.ride];
const times = (s: TrainsState): number => S.rideTimes[s.ride] ?? 1;
const excuseTarget = (ctx: GameContext, s: TrainsState, id: Id): string =>
	`${ctx.prefix}excuse:${s.ride}:${current(s).order.indexOf(id)}`;

/** Points for one ride. */
export function rideScores(ride: TrainRide, factor: number): Record<Id, number> {
	return Object.fromEntries(
		ride.order.map((id) => {
			const me = ride.riders[id];
			const led = me.follows === null ? undefined : ride.riders[me.follows];
			const followers = ride.order
				.filter((x) => ride.riders[x].follows === id)
				.map((x) => (ride.riders[x].side === me.side ? S.joined : S.tricked))
				.sort((a, b) => b - a)
				.slice(0, S.followersCounted);
			const points =
				(led?.side === me.side ? S.sameTrain : 0) + followers.reduce((a, b) => a + b, 0);
			return [id, points * factor];
		}),
	);
}

function closeDoors(ctx: GameContext, s: TrainsState): void {
	const ride = current(s);
	s.gains = rideScores(ride, times(s));
	for (const id of ride.order) {
		const me = ride.riders[id];
		s.totals[id] = (s.totals[id] ?? 0) + s.gains[id];
		if (ctx.isDoorman(id)) {
			continue;
		}
		if (me.excuse !== null && !me.byConductor) {
			s.past.push({ kind: "excuse", text: me.excuse, by: id, target: excuseTarget(ctx, s, id) });
		}
		const count = ride.order.filter(
			(x) => ride.riders[x].follows === id && ride.riders[x].side !== me.side,
		).length;
		s.past.push({ kind: "tricked", by: id, count });
		if (s.ride === S.rideTimes.length - 1) {
			const trip = content.trips.find((t) => t.first === ride.places[0])!;
			const others = shuffle(
				ctx,
				[...trip.leans_first, ...trip.leans_second]
					.map((t) => t.thing)
					.filter((x) => x !== me.bag.thing),
			).slice(0, 3);
			s.past.push({
				kind: "trip",
				by: id,
				places: ride.places,
				side: me.side,
				thing: me.bag.thing,
				others,
			});
		}
	}
}

const canPeek = (ctx: GameContext, s: TrainsState, id: Id | null): boolean =>
	(s.step === "explain" || s.step === "follow") &&
	ctx.hunts.some((h) => h.hunter === id) &&
	!s.peeks[id!];

export const trains: GameModule<TrainsState> = {
	id: "wrong-train",

	start(ctx) {
		const trips = shuffle(ctx, content.trips);
		return {
			step: "start",
			ride: -1,
			rides: dealSides(ctx, ctx.players).map((sides, r) => {
				const bags = dealBags(ctx, trips[r], sides);
				return {
					places: [trips[r].first, trips[r].second],
					order: shuffle(ctx, ctx.players),
					riders: Object.fromEntries(
						ctx.players.map((id) => [
							id,
							{
								side: sides[id],
								bag: bags[id],
								excuse: null,
								byConductor: false,
								follows: null,
								says: null,
							},
						]),
					),
				};
			}),
			peeks: {},
			gains: {},
			totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
			past: [],
		};
	},

	advance(ctx, s) {
		switch (s.step) {
			case "start":
			case "doors":
				if (s.ride + 1 >= S.rideTimes.length) {
					return null;
				}
				s.ride++;
				s.step = "ticket";
				return { name: "ticket", seconds: S.ticket };
			case "ticket":
				s.step = "explain";
				return { name: "explain", seconds: S.explain };
			case "explain":
				s.step = "follow";
				return { name: "follow", seconds: S.follow };
			case "follow":
				closeDoors(ctx, s);
				s.step = "doors";
				return { name: "doors", seconds: S.doors };
		}
	},

	act(ctx, s, id, a) {
		const me = current(s).riders[id];
		if (!me) {
			return "You don't have a ticket.";
		}
		if (a.do === "explain" && s.step === "explain") {
			const checked = ctx.text(a["text"], S.length);
			if (!checked.ok) {
				return checked.error;
			}
			Object.assign(me, { excuse: checked.text, byConductor: false });
			return null;
		}
		if (a.do === "follow" && s.step === "follow") {
			const who = a["who"];
			if (typeof who !== "string" || who === id || !current(s).order.includes(who)) {
				return "Follow someone else.";
			}
			me.follows = who;
			return null;
		}
		if (a.do === "say" && s.step === "follow") {
			if (!isInt(a["line"], 0, content.follow_lines.length - 1)) {
				return "Pick a line.";
			}
			me.says = a["line"];
			return null;
		}
		if (a.do === "peek") {
			const target = ctx.hunts.find((h) => h.hunter === id)?.target;
			if (!canPeek(ctx, s, id) || !target) {
				return "You can't look at anyone's ticket.";
			}
			s.peeks[id] = { ride: s.ride, who: target, side: current(s).riders[target].side };
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		const need = ctx.players.filter((id) => !ctx.isDoorman(id));
		if (s.step === "explain") {
			const done = need.filter((id) => current(s).riders[id].excuse !== null);
			return { need, done, early: true, counts: true };
		}
		if (s.step === "follow") {
			// People can switch until zero, so it never ends early.
			const done = need.filter((id) => current(s).riders[id].follows !== null);
			return { need, done, early: false, counts: true };
		}
		return { need: [], done: [], early: false, counts: false };
	},

	/** The conductor always tells the truth, and follows anyone. */
	auto(ctx, s, id) {
		const me = s.step === "start" ? undefined : current(s).riders[id];
		if (me && s.step === "explain" && me.excuse === null) {
			Object.assign(me, { excuse: me.bag.explains[me.side], byConductor: true });
		} else if (me && s.step === "follow") {
			me.follows ??= pick(
				ctx,
				ctx.players.filter((x) => x !== id),
			);
		}
	},

	bot(ctx, s, id) {
		const B = settings.bot;
		if (s.step !== "explain" && s.step !== "follow") {
			return null;
		}
		if (canPeek(ctx, s, id)) {
			return { in: between(ctx, B.trains.peekAfter), act: { do: "peek" } };
		}
		const { riders, order } = current(s);
		const me = riders[id];
		const soon = between(ctx, B.think);
		if (s.step === "explain") {
			const claim = ctx.random() < B.trains.truth ? me.side : other(me.side);
			return me.excuse === null
				? { in: soon, act: { do: "explain", text: me.bag.explains[claim] } }
				: null;
		}
		if (me.follows !== null) {
			return null;
		}
		const peek = s.peeks[id]?.ride === s.ride ? s.peeks[id] : undefined;
		const others = order.filter((x) => x !== id && !(x === peek?.who && peek.side !== me.side));
		const fits = others.filter((x) => riders[x].bag.leans === me.side);
		const who = peek?.side === me.side ? peek.who : pick(ctx, fits.length > 0 ? fits : others);
		return { in: soon, act: { do: "follow", who } };
	},

	view(ctx, s, viewer) {
		const ride = current(s);
		const mine = viewer === null ? undefined : ride.riders[viewer];
		const peek = viewer === null ? undefined : s.peeks[viewer];
		const open = s.step === "doors";
		const talking = s.step === "follow" || open;
		const count = (side: Side) => ride.order.filter((id) => ride.riders[id].side === side).length;
		return {
			ride: s.ride + 1,
			of: S.rideTimes.length,
			times: times(s),
			totals: s.totals,
			places: ride.places,
			counts: [count(0), count(1)],
			mine: mine ? { side: mine.side, excuse: mine.excuse } : null,
			canPeek: canPeek(ctx, s, viewer),
			peek: peek?.ride === s.ride ? { who: peek.who, side: peek.side } : null,
			riders: ride.order.map((id) => {
				const r = ride.riders[id];
				const target = excuseTarget(ctx, s, id);
				const covered = ctx.covered(target);
				return {
					id,
					thing: r.bag.thing,
					...(talking && {
						target,
						covered,
						text: covered ? null : (r.excuse ?? NO_EXCUSE),
						follows: r.follows,
						says: r.says,
					}),
					...(open && {
						side: r.side,
						/** The train they ended up on. */
						took: r.follows === null ? r.side : ride.riders[r.follows].side,
					}),
				};
			}),
			...(s.step === "follow" && {
				lines: content.follow_lines.map((l) =>
					l.text
						.replace("{first}", midSentence(ride.places[0]))
						.replace("{second}", midSentence(ride.places[1])),
				),
			}),
			...(open && { gains: s.gains }),
		};
	},

	scores: (_ctx, s) => s.totals,

	moments: (_ctx, s) => s.past,
};
