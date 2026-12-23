import { settings } from "../../game/settings.ts";
import type { Env, GameContext, GameModule, Id, Pending, Stroke } from "../../game/types.ts";
import { assignOthers, between, int, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };
import { addFeature, sketch } from "./sketch.ts";

const S = settings.pets;
const FEATURES = 6;
const OPTIONS = 5;
const MAX_STROKES = 400;
const MAX_NUMBERS = 12_000;

interface Poster {
	artist: Id;
	species: string;
	real: Array<number>;
	decoy: Array<number>;
	/** Six pets in the order they're shown. */
	lineup: Array<number>[];
	drawing: Array<Stroke>;
	vandal: Id | null;
	marks: Array<Stroke>;
	picks: Record<Id, number>;
}

export interface PetsState {
	step: "start" | "look" | "draw" | "ruin" | "find" | "reveal";
	round: number;
	rounds: number;
	/** This round's posters, in a random order that says nothing about the artist. */
	posters: Array<Poster>;
	/** Who ruined whose poster last round: `ruined[vandal] = artist`. */
	ruined?: Record<Id, Id>;
	poster: number;
	finished: Array<Id>;
	past: Array<{ round: number; index: number; poster: Poster; right: number }>;
	totals: Record<Id, number>;
}

const same = (a: Array<number>, b: Array<number>): boolean => a.every((v, i) => v === b[i]);

/** A copy of a pet with exactly `count` features changed. */
function vary(env: Env, pet: Array<number>, count: number): Array<number> {
	const change = new Set(
		shuffle(
			env,
			pet.map((_, i) => i),
		).slice(0, count),
	);
	return pet.map((v, i) => (change.has(i) ? (v + 1 + int(env, OPTIONS - 1)) % OPTIONS : v));
}

export function makeLineup(
	env: Env,
	real: Array<number>,
): { decoy: Array<number>; lineup: Array<number>[] } {
	const decoy = vary(env, real, 2);
	const lineup = [real, decoy];
	while (lineup.length < 6) {
		const next = vary(env, real, 2 + int(env, 3));
		if (!lineup.some((p) => same(p, next))) {
			lineup.push(next);
		}
	}
	return { decoy, lineup: shuffle(env, lineup) };
}

const colors = (ctx: GameContext): number => (ctx.rule === "oneColor" ? 1 : S.colors);
const inkLimit = (ctx: GameContext): number =>
	S.ink * S.canvas.width * S.canvas.height * (ctx.rule === "moreInk" ? 2 : 1);

/** Area a drawing covers: length times brush width, plus a dot for each start. */
export function inkUsed(strokes: Array<Stroke>): number {
	let area = 0;
	for (const s of strokes) {
		const width = S.brushes[s.b] ?? 0;
		area += width * width;
		for (let i = 2; i < s.p.length; i += 2) {
			area += width * Math.hypot(s.p[i] - s.p[i - 2], s.p[i + 1] - s.p[i - 1]);
		}
	}
	return area;
}

/** Checks a drawing from a browser. Returns null if anything is off. */
export function readStrokes(value: unknown, colorCount: number): Array<Stroke> | null {
	if (!Array.isArray(value) || value.length > MAX_STROKES) {
		return null;
	}
	let total = 0;
	const out: Array<Stroke> = [];
	for (const raw of value as Array<unknown>) {
		if (typeof raw !== "object" || raw === null) {
			return null;
		}
		const { c, b, p } = raw as Record<string, unknown>;
		if (!isInt(c, 0, colorCount - 1) || !isInt(b, 0, S.brushes.length - 1) || !Array.isArray(p)) {
			return null;
		}
		total += p.length;
		if (p.length < 2 || p.length % 2 !== 0 || total > MAX_NUMBERS) {
			return null;
		}
		if (!p.every((v, i): v is number => isInt(v, 0, i % 2 ? S.canvas.height : S.canvas.width))) {
			return null;
		}
		out.push({ c, b, p });
	}
	return out;
}

const current = (s: PetsState): Poster | undefined => s.posters[s.poster];
const target = (
	ctx: GameContext,
	s: PetsState,
	part: "poster" | "marks",
	index = s.poster,
	round = s.round,
): string => `${ctx.prefix}${part}:${round}:${index}`;

const pickers = (ctx: GameContext, p: Poster): Array<Id> =>
	ctx.players.filter((id) => id !== p.artist && id !== p.vandal && !ctx.isDoorman(id));

/** Points for one poster, given what the room has covered. */
function score(ctx: GameContext, s: PetsState): Record<Id, number> {
	const p = current(s);
	const out: Record<Id, number> = {};
	if (!p || ctx.covered(target(ctx, s, "poster"))) {
		return out;
	}
	const add = (id: Id, n: number) => (out[id] = (out[id] ?? 0) + n);
	const marksCovered = ctx.covered(target(ctx, s, "marks"));
	for (const [id, i] of Object.entries(p.picks)) {
		const choice = p.lineup[i];
		if (same(choice, p.real)) {
			add(id, S.finder);
			add(p.artist, S.artist);
		} else if (same(choice, p.decoy) && p.vandal && !marksCovered && !ctx.isDoorman(p.vandal)) {
			add(p.vandal, S.vandal);
		}
	}
	return out;
}

const right = (p: Poster): number =>
	Object.values(p.picks).filter((i) => same(p.lineup[i], p.real)).length;

export const pets: GameModule<PetsState> = {
	id: "pets",

	start: (ctx) => ({
		step: "start",
		round: -1,
		rounds: ctx.players.length <= S.twoRoundsUpTo ? 2 : 1,
		posters: [],
		poster: -1,
		finished: [],
		past: [],
		totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
	}),

	advance(ctx, s) {
		const look = () => {
			if (s.round + 1 >= s.rounds) {
				return null;
			}
			s.round++;
			const seen: Array<number>[] = [];
			s.posters = shuffle(ctx, ctx.players).map((artist) => {
				let real: Array<number>;
				do {
					real = Array.from({ length: FEATURES }, () => int(ctx, OPTIONS));
				} while (seen.some((p) => same(p, real)));
				seen.push(real);
				return {
					artist,
					species: s.round === 0 ? "cat" : pick(ctx, content.lost_pets.round_two),
					real,
					...makeLineup(ctx, real),
					drawing: [],
					vandal: null,
					marks: [],
					picks: {},
				};
			});
			s.poster = -1;
			s.finished = [];
			s.step = "look";
			return { name: "look", seconds: S.look[s.round] ?? S.look.at(-1)! };
		};
		const find = () => {
			// The doorman's posters never go up.
			do {
				s.poster++;
			} while (current(s) && ctx.isDoorman(current(s)!.artist));
			if (!current(s)) {
				return look();
			}
			s.step = "find";
			return { name: "find", seconds: S.find };
		};
		switch (s.step) {
			case "start":
				return look();
			case "look":
				s.step = "draw";
				return { name: "draw", seconds: S.draw };
			case "draw": {
				const artists = ctx.players.filter((id) => !ctx.isDoorman(id));
				// With two people, each must be left free to guess the other's poster.
				// Only a person hunting the other one breaks that, and only once.
				const two = artists.filter((id) => !ctx.isBot(id)).length === 2;
				const mixed = (a: Id, b: Id) => !two || ctx.isBot(a) !== ctx.isBot(b);
				const hunts = ctx.hunts.filter(
					(h) => mixed(h.hunter, h.target) || (s.round === 0 && !ctx.isBot(h.hunter)),
				);
				// With one bot, somebody's poster can only be guessed by the bot. Turning
				// the second round around makes it each person's turn once.
				const before = s.ruined;
				const turn =
					two &&
					artists.length === 3 &&
					!!before &&
					artists.every((id) => before[id] !== undefined);
				const vandals: Record<Id, Id> =
					artists.length < 2
						? {}
						: turn
							? Object.fromEntries(artists.map((id) => [before[id], id]))
							: assignOthers(
									ctx,
									artists,
									hunts.map((h) => ({ from: h.hunter, to: h.target })),
									mixed,
								);
				for (const [vandal, artist] of Object.entries(vandals)) {
					s.posters.find((p) => p.artist === artist)!.vandal = vandal;
				}
				s.ruined = vandals;
				s.finished = [];
				s.step = "ruin";
				return { name: "ruin", seconds: S.ruin };
			}
			case "ruin":
				return find();
			case "find":
				s.step = "reveal";
				return { name: "reveal", seconds: S.reveal };
			case "reveal": {
				const p = current(s)!;
				for (const [id, n] of Object.entries(score(ctx, s))) {
					s.totals[id] += n;
				}
				s.past.push({ round: s.round, index: s.poster, poster: p, right: right(p) });
				return find();
			}
		}
	},

	act(ctx, s, id, a) {
		if ((a.do === "draft" || a.do === "finish") && (s.step === "draw" || s.step === "ruin")) {
			if (s.finished.includes(id)) {
				return "You've already handed it in.";
			}
			const strokes = readStrokes(a["strokes"], colors(ctx));
			if (!strokes) {
				return "That drawing didn't come through.";
			}
			if (s.step === "draw") {
				const p = s.posters.find((x) => x.artist === id);
				if (!p) {
					return "You don't have a poster.";
				}
				p.drawing = strokes;
			} else {
				const p = s.posters.find((x) => x.vandal === id);
				if (!p) {
					return "You don't have a poster to ruin.";
				}
				if (inkUsed(strokes) > inkLimit(ctx) * 1.01) {
					return "You're out of ink.";
				}
				p.marks = strokes;
			}
			if (a.do === "finish") {
				s.finished.push(id);
			}
			return null;
		}
		if (a.do === "pick" && s.step === "find") {
			const p = current(s)!;
			if (!pickers(ctx, p).includes(id)) {
				return "You already know the answer.";
			}
			if (!isInt(a["pet"], 0, p.lineup.length - 1)) {
				return "Pick a pet.";
			}
			p.picks[id] = a["pet"];
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		const people = ctx.players.filter((id) => !ctx.isDoorman(id));
		if (s.step === "draw") {
			return { need: people, done: s.finished, early: true, counts: true };
		}
		if (s.step === "ruin") {
			const need = people.filter((id) => s.posters.some((p) => p.vandal === id));
			return { need, done: s.finished, early: true, counts: true };
		}
		if (s.step === "find") {
			const p = current(s)!;
			return {
				need: pickers(ctx, p),
				done: Object.keys(p.picks),
				early: true,
				counts: true,
				secret: true,
			};
		}
		return { need: [], done: [], early: false, counts: false };
	},

	// Drawings are saved while someone draws, so a half-finished poster still counts.
	auto() {},

	bot(ctx, s, id) {
		const B = settings.bot;
		const soon = between(ctx, B.think);
		if (s.step === "draw" || s.step === "ruin") {
			if (s.finished.includes(id)) {
				return null;
			}
			const own = s.posters.find((p) => p.artist === id);
			const job = s.posters.find((p) => p.vandal === id);
			if (s.step === "ruin") {
				return (
					(job && {
						in: soon,
						act: {
							do: "finish",
							strokes: addFeature(ctx, job, colors(ctx)),
						},
					}) ??
					null
				);
			}
			if (!own) {
				return null;
			}
			const [least, most] = B.pets.wrong;
			const seen = vary(ctx, own.real, least + int(ctx, most - least + 1));
			return { in: soon, act: { do: "finish", strokes: sketch(ctx, seen, colors(ctx)) } };
		}
		const p = current(s);
		if (s.step !== "find" || !p || !pickers(ctx, p).includes(id) || p.picks[id] !== undefined) {
			return null;
		}
		const roll = ctx.random();
		const want =
			roll < B.pets.picksReal
				? p.real
				: roll < B.pets.picksReal + B.pets.picksDecoy
					? p.decoy
					: pick(
							ctx,
							p.lineup.filter((x) => !same(x, p.real) && !same(x, p.decoy)),
						);
		return { in: soon, act: { do: "pick", pet: p.lineup.findIndex((x) => same(x, want)) } };
	},

	view(ctx, s, viewer) {
		const head = {
			round: s.round + 1,
			of: s.rounds,
			totals: s.totals,
			colors: colors(ctx),
			ink: Math.round(inkLimit(ctx)),
		};
		const own = s.posters.find((p) => p.artist === viewer);
		if (s.step === "look") {
			return { ...head, species: own?.species ?? null, pet: own?.real ?? null };
		}
		if (s.step === "draw") {
			return {
				...head,
				species: own?.species ?? null,
				strokes: own?.drawing ?? null,
				finished: s.finished.includes(viewer ?? ""),
			};
		}
		if (s.step === "ruin") {
			const p = s.posters.find((x) => x.vandal === viewer);
			return {
				...head,
				species: p?.species ?? null,
				job: p ? { drawing: p.drawing, real: p.real, decoy: p.decoy, strokes: p.marks } : null,
				finished: s.finished.includes(viewer ?? ""),
			};
		}
		const p = current(s);
		if (!p) {
			return head;
		}
		const posterCovered = ctx.covered(target(ctx, s, "poster"));
		const marksCovered = ctx.covered(target(ctx, s, "marks"));
		const marks = marksCovered ? [] : p.marks;
		const shared = {
			...head,
			species: p.species,
			number: s.posters.filter((x, i) => i <= s.poster && !ctx.isDoorman(x.artist)).length,
			ofPosters: s.posters.filter((x) => !ctx.isDoorman(x.artist)).length,
			lineup: p.lineup,
			targets: { poster: target(ctx, s, "poster"), marks: target(ctx, s, "marks") },
			covered: posterCovered,
		};
		if (s.step === "find") {
			const role =
				viewer === p.artist ? "artist" : viewer !== null && viewer === p.vandal ? "vandal" : null;
			return {
				...shared,
				role,
				// The artist isn't told that someone touched their poster.
				strokes: posterCovered ? [] : role === "artist" ? p.drawing : [...p.drawing, ...marks],
				picked: (viewer && p.picks[viewer]) ?? null,
				...(role === "vandal" && { real: p.real, decoy: p.decoy }),
				...(role === "artist" && { real: p.real }),
			};
		}
		return {
			...shared,
			artist: p.artist,
			vandal: p.vandal,
			drawing: posterCovered ? [] : p.drawing,
			marks: posterCovered ? [] : marks,
			real: p.real,
			decoy: p.decoy,
			picks: p.picks,
			gains: score(ctx, s),
		};
	},

	scores: (_ctx, s) => s.totals,

	moments: (ctx, s) =>
		s.past.map(({ round, index, poster: p, right: n }) => {
			const others = shuffle(
				ctx,
				p.lineup.filter((x) => !same(x, p.real) && !same(x, p.decoy)),
			).slice(0, 2);
			return {
				kind: "pet" as const,
				by: p.artist,
				vandal: p.vandal,
				species: p.species,
				real: p.real,
				options: shuffle(ctx, [p.real, p.decoy, ...others]),
				drawing: p.drawing,
				marks: p.marks,
				right: n,
				target: target(ctx, s, "poster", index, round),
			};
		}),
};
