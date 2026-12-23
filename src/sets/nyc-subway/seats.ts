import { settings } from "../../game/settings.ts";
import type { Env, GameContext, GameModule, Id, Moment, Pending } from "../../game/types.ts";
import { between, int, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };

const S = settings.seats;

export const objects = ["book", "phone", "coffee"] as const;
const habits = Object.keys(S.habits) as Array<keyof typeof S.habits>;
type Habit = (typeof habits)[number];

interface Stranger {
	object: (typeof objects)[number];
	habit: Habit;
	/** Which stop of theirs this is, from 1. */
	stop: number;
	leaving: boolean;
	/** Looks like they're about to leave. */
	sign: boolean;
}

interface Place {
	seat: number;
	/**
	 * Stops spent here, this one included. Someone who was cut in front of has
	 * half a stop less, which puts them right behind whoever did it.
	 */
	wait: number;
}

export interface SeatsState {
	step: "start" | "stand" | "doors" | "grandma" | "answer";
	/** From 0. */
	stop: number;
	standAt: number;
	/** What each object means, for the whole game. */
	means: Record<string, Habit>;
	strangers: Array<Stranger>;
	places: Record<Id, Place>;
	/** Who has made a choice at this stop. Bots only choose once. */
	chose: Array<Id>;
	cuts: Array<{ hunter: Id; target: Id; stop: number }>;
	/** Who sat at this stop, and the points for it. */
	sat: Record<Id, number>;
	grandmaCame: number;
	line: string;
	sleeps: Record<Id, boolean>;
	points: Record<Id, Id>;
	gains: Record<Id, number>;
	totals: Record<Id, number>;
	past: Array<{ kind: "sat" | "slept" | "stood"; by: Id }>;
}

const times = (s: SeatsState): number => S.stopTimes[s.stop] ?? 1;
const real = (ctx: GameContext): Array<Id> => ctx.players.filter((id) => !ctx.isDoorman(id));
const sitters = (s: SeatsState): Array<Id> => Object.keys(s.sat);
const needs = (ctx: GameContext) => (ctx.rule === "twoGrandmas" ? S.twoGrandmas : S.grandmaNeeds);

function arrive(ctx: GameContext, means: Record<string, Habit>): Stranger {
	const object = pick(ctx, objects);
	return ctx.rule === "allCoffee"
		? { object: "coffee", habit: pick(ctx, habits), stop: 1, leaving: false, sign: false }
		: { object, habit: means[object], stop: 1, leaving: false, sign: false };
}

/** Decides who gets off here, and who looks like it. */
export function decide(env: Env, strangers: Array<Stranger>): void {
	for (const x of strangers) {
		x.leaving = env.random() < (S.leaves[x.stop - 1] ?? 1);
	}
	if (!strangers.some((x) => x.leaving)) {
		const longest = Math.max(...strangers.map((x) => x.stop));
		pick(
			env,
			strangers.filter((x) => x.stop === longest),
		).leaving = true;
	}
	for (const x of strangers) {
		x.sign = env.random() < S.habits[x.habit][x.leaving ? 0 : 1];
	}
}

const gain = (ctx: GameContext, s: SeatsState, id: Id, n: number): void => {
	if (!ctx.players.includes(id)) {
		return;
	}
	s.gains[id] = (s.gains[id] ?? 0) + n;
	s.totals[id] = (s.totals[id] ?? 0) + n;
};
const note = (
	ctx: GameContext,
	s: SeatsState,
	kind: SeatsState["past"][number]["kind"],
	by: Id,
): void => {
	if (!ctx.isDoorman(by)) {
		s.past.push({ kind, by });
	}
};

function openDoors(ctx: GameContext, s: SeatsState): void {
	s.gains = {};
	s.sat = {};
	s.strangers.forEach((x, seat) => {
		if (!x.leaving) {
			return;
		}
		const here = Object.entries(s.places).filter(([, p]) => p.seat === seat);
		const longest = Math.max(...here.map(([, p]) => p.wait));
		const first = here.filter(([, p]) => p.wait === longest).map(([id]) => id);
		for (const id of first) {
			s.sat[id] = (first.length === 1 ? S.alone : S.tie) * times(s);
			gain(ctx, s, id, s.sat[id]);
			note(ctx, s, "sat", id);
		}
		// Whoever didn't get the seat has nobody left to wait for.
		for (const [id] of here) {
			delete s.places[id];
		}
	});
}

function settleGrandma(ctx: GameContext, s: SeatsState): void {
	const stood = sitters(s).filter((id) => s.sleeps[id] === false);
	const safe = stood.length >= needs(ctx).stand;
	s.gains = {};
	for (const id of sitters(s)) {
		if (stood.includes(id)) {
			gain(ctx, s, id, S.stoodUp * times(s) - s.sat[id]);
			note(ctx, s, "stood", id);
		} else {
			gain(ctx, s, id, safe ? 0 : -s.sat[id]);
			note(ctx, s, "slept", id);
		}
	}
	for (const [id, at] of Object.entries(s.points)) {
		if (!stood.includes(at)) {
			gain(ctx, s, id, S.pointed * times(s));
		}
	}
}

/** Where the target stands, if this player can still cut in front of them. */
function cutSpot(ctx: GameContext, s: SeatsState, id: Id): { target: Id; place: Place } | null {
	const hunt = ctx.hunts.find((h) => h.hunter === id);
	const place = hunt && s.places[hunt.target];
	const open =
		s.step === "stand" &&
		ctx.now <= s.standAt + ctx.ms(S.cut) &&
		!s.cuts.some((c) => c.hunter === id);
	return hunt && place && open ? { target: hunt.target, place } : null;
}

export const seats: GameModule<SeatsState> = {
	id: "someones-sitting-there",

	start(ctx) {
		const dealt = shuffle(ctx, habits);
		const means = Object.fromEntries(objects.map((o, i) => [o, dealt[i]]));
		const count = S.strangers[ctx.players.length] ?? S.strangers[8];
		const strangers = Array.from({ length: count }, () => arrive(ctx, means));
		for (const x of strangers.slice(0, Math.round(count * S.alreadyThere))) {
			// Everyone gets one stop older as the first stop begins.
			x.stop = 2;
		}
		return {
			step: "start",
			stop: -1,
			standAt: 0,
			means,
			strangers: shuffle(ctx, strangers),
			places: {},
			chose: [],
			cuts: [],
			sat: {},
			grandmaCame: 0,
			line: "",
			sleeps: {},
			points: {},
			gains: {},
			totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
			past: [],
		};
	},

	advance(ctx, s) {
		const stand = () => {
			if (s.stop + 1 >= S.stopTimes.length) {
				return null;
			}
			if (s.stop >= 0) {
				s.strangers = s.strangers.map((x) =>
					x.leaving ? arrive(ctx, s.means) : { ...x, stop: x.stop + 1 },
				);
			}
			s.stop++;
			s.step = "stand";
			s.standAt = ctx.now;
			s.chose = [];
			s.sat = {};
			for (const p of Object.values(s.places)) {
				p.wait++;
			}
			decide(ctx, s.strangers);
			return { name: "stand", seconds: S.stand };
		};
		switch (s.step) {
			case "start":
				return stand();
			case "stand":
				openDoors(ctx, s);
				s.step = "doors";
				return { name: "doors", seconds: S.doors };
			case "doors":
				if (s.stop === 0 || sitters(s).length < needs(ctx).sitters) {
					return stand();
				}
				s.step = "grandma";
				s.sleeps = {};
				s.points = {};
				s.line = pick(ctx, content.grandma_lines);
				return {
					name: "grandma",
					seconds: s.grandmaCame++ === 0 ? S.grandmaFirst : S.grandma,
				};
			case "grandma":
				settleGrandma(ctx, s);
				s.step = "answer";
				return { name: "answer", seconds: S.answer };
			case "answer":
				return stand();
		}
	},

	act(ctx, s, id, a) {
		if (a.do === "stand" && s.step === "stand") {
			const seat = a["seat"];
			if (!isInt(seat, 0, s.strangers.length - 1)) {
				return "Pick a stranger.";
			}
			if (!s.chose.includes(id)) {
				s.chose.push(id);
			}
			if (s.places[id]?.seat !== seat) {
				s.places[id] = { seat, wait: 1 };
			}
			return null;
		}
		if (a.do === "cut" && s.step === "stand") {
			const spot = cutSpot(ctx, s, id);
			if (!spot) {
				return "You can't cut in line right now.";
			}
			const { target, place } = spot;
			s.places[id] = { seat: place.seat, wait: place.wait };
			place.wait -= 0.5;
			s.cuts.push({ hunter: id, target, stop: s.stop });
			if (!s.chose.includes(id)) {
				s.chose.push(id);
			}
			return null;
		}
		if (a.do === "sleep" && s.step === "grandma") {
			if (s.sat[id] === undefined) {
				return "You aren't sitting.";
			}
			if (typeof a["on"] !== "boolean") {
				return "Sleep or stand up?";
			}
			s.sleeps[id] = a["on"];
			return null;
		}
		if (a.do === "point" && s.step === "grandma") {
			if (s.sat[id] !== undefined) {
				return "You're busy looking asleep.";
			}
			if (typeof a["who"] !== "string" || s.sat[a["who"]] === undefined) {
				return "Point at someone who's sitting.";
			}
			s.points[id] = a["who"];
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		if (s.step === "stand") {
			// People can switch until zero, so it never ends early.
			return { need: real(ctx), done: Object.keys(s.places), early: false, counts: true };
		}
		if (s.step === "grandma") {
			const done = [...Object.keys(s.sleeps), ...Object.keys(s.points)];
			return { need: real(ctx), done, early: true, counts: true };
		}
		return { need: [], done: [], early: false, counts: false };
	},

	/** The conductor stands still, and always gives up his seat. */
	auto(ctx, s, id) {
		if (s.step === "stand") {
			s.places[id] ??= { seat: int(ctx, s.strangers.length), wait: 1 };
		} else if (s.step === "grandma" && s.sat[id] !== undefined) {
			s.sleeps[id] ??= false;
		}
	},

	bot(ctx, s, id) {
		const B = settings.bot;
		if (s.step === "stand") {
			if (cutSpot(ctx, s, id)) {
				return { in: between(ctx, B.seats.cutAfter), act: { do: "cut" } };
			}
			if (s.chose.includes(id)) {
				return null;
			}
			const here = s.places[id];
			const ready = s.strangers.flatMap((x, i) => (x.sign && i !== here?.seat ? [i] : []));
			const stay = here && (ready.length === 0 || ctx.random() < B.seats.stays);
			const any = s.strangers.map((_, i) => i);
			const seat = stay ? here.seat : pick(ctx, ready.length > 0 ? ready : any);
			return { in: between(ctx, B.seats.choose), act: { do: "stand", seat } };
		}
		if (s.step === "grandma") {
			const soon = between(ctx, B.think);
			if (s.sat[id] !== undefined) {
				return s.sleeps[id] === undefined
					? { in: soon, act: { do: "sleep", on: ctx.random() < B.seats.sleeps } }
					: null;
			}
			return s.points[id] === undefined
				? { in: soon, act: { do: "point", who: pick(ctx, sitters(s)) } }
				: null;
		}
		return null;
	},

	view(ctx, s, viewer) {
		const open = s.step !== "stand";
		const head = {
			stop: s.stop + 1,
			of: S.stopTimes.length,
			name: content.place_words.stops[s.stop] ?? "",
			times: times(s),
			totals: s.totals,
			strangers: s.strangers.map((x) => ({
				object: x.object,
				sign: x.sign,
				stops: x.stop,
				...(open && { left: x.leaving }),
			})),
		};
		if (s.step === "stand") {
			return {
				...head,
				places: Object.fromEntries(
					Object.entries(s.places).map(([id, p]) => [
						id,
						{ seat: p.seat, wait: Math.ceil(p.wait), behind: p.wait % 1 !== 0 },
					]),
				),
				cuts: s.cuts
					.filter((c) => c.stop === s.stop)
					.map(({ hunter, target }) => ({ hunter, target })),
				canCut: viewer !== null && cutSpot(ctx, s, viewer) !== null,
				cutUntil: s.standAt + ctx.ms(S.cut),
			};
		}
		if (s.step === "doors") {
			return { ...head, sat: s.sat, gains: s.gains };
		}
		if (s.step === "grandma") {
			return {
				...head,
				sitters: sitters(s),
				line: s.line,
				needStand: needs(ctx).stand,
				sleep: (viewer && s.sleeps[viewer]) ?? null,
				point: (viewer && s.points[viewer]) ?? null,
			};
		}
		return {
			...head,
			slept: Object.fromEntries(sitters(s).map((id) => [id, s.sleeps[id] ?? true])),
			safe: sitters(s).filter((id) => s.sleeps[id] === false).length >= needs(ctx).stand,
			points: s.points,
			gains: s.gains,
		};
	},

	scores: (_ctx, s) => s.totals,

	moments: (_ctx, s): Array<Moment> => s.past,
};
