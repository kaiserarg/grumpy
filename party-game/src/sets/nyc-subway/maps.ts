import { settings } from "../../game/settings.ts";
import type { Env, GameContext, GameModule, Hunt, Id, MapLine, Pending } from "../../game/types.ts";
import { between, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };
import { readMap, titleStyle, tooClose } from "./map-rules.ts";

const S = settings.maps;

type Title = (typeof content.map_titles)[number];

interface Option {
	text: string;
	real: boolean;
	/** Who wrote this fake, or null when it came with the game. */
	by: Id | null;
	/** Goes up instead if the room covers it. */
	spare: string;
}

interface TransitMap {
	artist: Id;
	title: string;
	/** The game's own fakes. The last one always goes up. */
	stock: Array<string>;
	/** How many lines this artist gets. */
	most: number;
	lines: Array<MapLine>;
	fakers: Array<Id>;
	fakes: Record<Id, string>;
	options: Array<Option>;
	picks: Record<Id, number>;
}

export interface MapsState {
	step: "start" | "try" | "draw" | "rename" | "read" | "reveal";
	round: number;
	rounds: number;
	/** This round's maps, in a random order that says nothing about the artist. */
	maps: Array<TransitMap>;
	map: number;
	finished: Array<Id>;
	usedTitles: Array<string>;
	past: Array<{ round: number; index: number; map: TransitMap }>;
	totals: Record<Id, number>;
}

const real = (ctx: GameContext): Array<Id> => ctx.players.filter((id) => !ctx.isDoorman(id));
const current = (s: MapsState): TransitMap | undefined => s.maps[s.map];
const mapTarget = (ctx: GameContext, round: number, index: number): string =>
	`${ctx.prefix}map:${round}:${index}`;
const titleTarget = (ctx: GameContext, round: number, index: number, k: number): string =>
	`${ctx.prefix}title:${round}:${index}:${k}`;

/**
 * Who renames which map: `result[artist] = fakers`. Every map gets two fakers,
 * everyone renames two, and a hunter always gets their target's map.
 */
export function assignFakers(
	env: Env,
	artists: ReadonlyArray<Id>,
	hunts: ReadonlyArray<Hunt>,
	isBot: (id: Id) => boolean,
): Record<Id, Array<Id>> {
	const people = artists.filter((id) => !isBot(id));
	const bots = artists.filter(isBot);
	if (people.length === 2 && bots.length === 2) {
		// Each person has to be free to guess the other's map, so bots rename those.
		const out = Object.fromEntries(artists.map((id) => [id, isBot(id) ? [...people] : [...bots]]));
		const hunt = hunts.find((h) => people.includes(h.hunter) && people.includes(h.target));
		if (hunt) {
			const [helper, spared] = shuffle(env, bots);
			out[hunt.target] = [hunt.hunter, spared];
			out[spared] = [hunt.target, helper];
		}
		return out;
	}
	const each = Math.min(S.fakers, artists.length - 1);
	let best: Record<Id, Array<Id>> = {};
	let most = -1;
	const wanted = hunts.filter((h) => artists.includes(h.hunter) && artists.includes(h.target));
	for (let tries = 0; tries < 500 && most < wanted.length; tries++) {
		const order = shuffle(env, artists);
		const next = Object.fromEntries(
			order.map((id, i) => [
				id,
				Array.from({ length: each }, (_, k) => order[(i + k + 1) % order.length]),
			]),
		);
		const met = wanted.filter((h) => next[h.target].includes(h.hunter)).length;
		if (met > most) {
			[best, most] = [next, met];
		}
	}
	return best;
}

/** Fakes from the game that don't clash with a title already on this map. */
function freeStock(map: TransitMap, taken: Array<string>): Array<string> {
	const fits = (t: string) => ![map.title, ...taken].some((x) => tooClose(x, t));
	return [
		...map.stock.slice(0, -1).filter(fits),
		...content.map_titles.filter((t) => t.title !== map.title).flatMap((t) => t.fakes.filter(fits)),
	];
}
const house = (map: TransitMap): string => map.stock.at(-1)!;
const written = (map: TransitMap): Array<string> => Object.values(map.fakes);

function hangTitles(ctx: GameContext, map: TransitMap): void {
	const taken = [house(map), ...written(map)];
	const next = (): string => {
		const [text] = freeStock(map, taken);
		taken.push(text);
		return text;
	};
	const fakes: Array<{ text: string; by: Id | null }> = map.fakers.flatMap((by) =>
		map.fakes[by] === undefined ? [] : [{ text: map.fakes[by], by }],
	);
	while (fakes.length < S.fakers) {
		fakes.push({ text: next(), by: null });
	}
	map.options = shuffle(ctx, [
		{ text: map.title, real: true, by: null, spare: map.title },
		...[...fakes, { text: house(map), by: null }].map((f) => ({
			...f,
			real: false,
			spare: next(),
		})),
	]);
}

const isCovered = (ctx: GameContext, s: MapsState, k: number): boolean =>
	!current(s)!.options[k].real && ctx.covered(titleTarget(ctx, s.round, s.map, k));

/** Points for the map on show, given what the room has covered. */
function score(ctx: GameContext, s: MapsState): Record<Id, number> {
	const map = current(s);
	const out: Record<Id, number> = {};
	if (!map || ctx.covered(mapTarget(ctx, s.round, s.map))) {
		return out;
	}
	const add = (id: Id, n: number) => (out[id] = (out[id] ?? 0) + n);
	for (const [id, k] of Object.entries(map.picks)) {
		const { real: right, by } = map.options[k];
		if (right) {
			add(id, S.finder);
			add(map.artist, S.artist);
		} else if (by !== null && !isCovered(ctx, s, k)) {
			add(by, S.faker);
		}
	}
	return out;
}

const pickers = (ctx: GameContext, map: TransitMap): Array<Id> =>
	real(ctx).filter((id) => id !== map.artist);

export const maps: GameModule<MapsState> = {
	id: "not-to-scale",

	start: (ctx) => ({
		step: "start",
		round: -1,
		rounds: ctx.players.length <= S.twoRoundsUpTo ? 2 : 1,
		maps: [],
		map: -1,
		finished: [],
		usedTitles: [],
		past: [],
		totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
	}),

	advance(ctx, s) {
		const draw = () => {
			if (s.round + 1 >= s.rounds) {
				return null;
			}
			s.round++;
			const deal = (from: Array<Title>): Title => {
				const title = pick(
					ctx,
					from.filter((t) => !s.usedTitles.includes(t.title)),
				);
				s.usedTitles.push(title.title);
				return title;
			};
			const drawn = new Set(content.bot.maps.map((m) => m.title));
			const ready = content.map_titles.filter((t) => drawn.has(t.title));
			const rest = content.map_titles.filter((t) => !drawn.has(t.title));
			const hunted = s.round === 0 ? ctx.hunts.map((h) => h.target) : [];
			// Bots go first, because they can only draw titles they have a map for.
			const seats = [...ctx.players].sort((a, b) => Number(ctx.isBot(b)) - Number(ctx.isBot(a)));
			s.maps = shuffle(
				ctx,
				seats.map((artist): TransitMap => {
					const fresh = rest.some((t) => !s.usedTitles.includes(t.title));
					const all = fresh ? content.map_titles : ready;
					const { title, fakes } = deal(ctx.isBot(artist) ? ready : all);
					return {
						artist,
						title,
						stock: fakes,
						most: ctx.rule === "threeLines" || hunted.includes(artist) ? S.fewLines : S.lines,
						lines: [],
						fakers: [],
						fakes: {},
						options: [],
						picks: {},
					};
				}),
			);
			s.map = -1;
			s.finished = [];
			s.step = "draw";
			return { name: "draw", seconds: S.draw };
		};
		const read = () => {
			// The conductor's maps never go up.
			do {
				s.map++;
			} while (current(s) && ctx.isDoorman(current(s)!.artist));
			if (!current(s)) {
				return draw();
			}
			s.step = "read";
			return { name: "read", seconds: S.read };
		};
		switch (s.step) {
			case "start":
				s.step = "try";
				return { name: "try", seconds: S.try };
			case "try":
				return draw();
			case "draw": {
				const fakers = assignFakers(ctx, real(ctx), s.round === 0 ? ctx.hunts : [], ctx.isBot);
				for (const map of s.maps) {
					map.fakers = fakers[map.artist] ?? [];
				}
				s.finished = [];
				s.step = "rename";
				return { name: "rename", seconds: S.rename };
			}
			case "rename":
				for (const map of s.maps) {
					hangTitles(ctx, map);
				}
				return read();
			case "read":
				s.step = "reveal";
				return { name: "reveal", seconds: S.reveal };
			case "reveal": {
				for (const [id, n] of Object.entries(score(ctx, s))) {
					s.totals[id] = (s.totals[id] ?? 0) + n;
				}
				s.past.push({ round: s.round, index: s.map, map: current(s)! });
				return read();
			}
		}
	},

	act(ctx, s, id, a) {
		if ((a.do === "draft" || a.do === "finish") && s.step === "draw") {
			const map = s.maps.find((m) => m.artist === id);
			if (!map) {
				return "You don't have a map to draw.";
			}
			if (s.finished.includes(id)) {
				return "You've already handed it in.";
			}
			const lines = readMap(a["lines"], map.most);
			if (!lines) {
				return "That map didn't come through.";
			}
			map.lines = lines;
			if (a.do === "finish") {
				s.finished.push(id);
			}
			return null;
		}
		if (a.do === "rename" && s.step === "rename") {
			const i = a["map"];
			if (!isInt(i, 0, s.maps.length - 1) || !s.maps[i].fakers.includes(id)) {
				return "That one isn't yours to rename.";
			}
			const checked = ctx.text(a["text"], S.length);
			if (!checked.ok) {
				return checked.error;
			}
			const map = s.maps[i];
			const others = Object.entries(map.fakes).flatMap(([by, t]) => (by === id ? [] : [t]));
			if ([map.title, house(map), ...others].some((t) => tooClose(t, checked.text))) {
				return "Too close to a title that's already on this map. Try another.";
			}
			map.fakes[id] = checked.text;
			return null;
		}
		if (a.do === "pick" && s.step === "read") {
			const map = current(s)!;
			if (!pickers(ctx, map).includes(id)) {
				return "You drew this one.";
			}
			const k = a["title"];
			if (!isInt(k, 0, map.options.length - 1)) {
				return "Pick a title.";
			}
			if (map.options[k].by === id) {
				return "You wrote that one.";
			}
			map.picks[id] = k;
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		if (s.step === "draw") {
			return { need: real(ctx), done: s.finished, early: true, counts: true };
		}
		if (s.step === "rename") {
			const jobs = (id: Id) => s.maps.filter((m) => m.fakers.includes(id));
			const need = real(ctx).filter((id) => jobs(id).length > 0);
			const done = need.filter((id) => jobs(id).every((m) => m.fakes[id] !== undefined));
			return { need, done, early: true, counts: true };
		}
		if (s.step === "read") {
			const map = current(s)!;
			const done = Object.keys(map.picks);
			return { need: pickers(ctx, map), done, early: true, counts: true, secret: true };
		}
		return { need: [], done: [], early: false, counts: false };
	},

	// Maps are saved while someone draws, so a half-finished one still counts.
	// The game's own fakes fill in for anyone who doesn't write one.
	auto() {},

	bot(ctx, s, id) {
		const soon = between(ctx, settings.bot.think);
		if (s.step === "draw") {
			const map = s.maps.find((m) => m.artist === id);
			const drawn = content.bot.maps.find((m) => m.title === map?.title);
			if (!map || s.finished.includes(id)) {
				return null;
			}
			const lines = (drawn?.lines ?? []).slice(0, map.most).map((p, c) => ({ c, p }));
			return { in: soon, act: { do: "finish", lines } };
		}
		if (s.step === "rename") {
			const i = s.maps.findIndex((m) => m.fakers.includes(id) && m.fakes[id] === undefined);
			if (i < 0) {
				return null;
			}
			const map = s.maps[i];
			const [text] = freeStock(map, [house(map), ...written(map)]);
			return { in: soon, act: { do: "rename", map: i, text } };
		}
		const map = current(s);
		if (s.step !== "read" || !map || map.artist === id || map.picks[id] !== undefined) {
			return null;
		}
		const right = ctx.random() < settings.bot.maps.picksReal;
		const options = map.options.flatMap((o, k) => (o.real === right && o.by !== id ? [k] : []));
		return { in: soon, act: { do: "pick", title: pick(ctx, options) } };
	},

	view(ctx, s, viewer) {
		const head = { round: s.round + 1, of: s.rounds, totals: s.totals };
		if (s.step === "draw") {
			const own = s.maps.find((m) => m.artist === viewer);
			return {
				...head,
				title: own?.title ?? null,
				lines: own?.lines ?? null,
				most: own?.most ?? null,
				finished: s.finished.includes(viewer ?? ""),
			};
		}
		if (s.step === "rename") {
			return {
				...head,
				jobs: s.maps.flatMap((m, i) => {
					const target = mapTarget(ctx, s.round, i);
					return viewer !== null && m.fakers.includes(viewer)
						? [
								{
									i,
									target,
									lines: ctx.covered(target) ? [] : m.lines,
									text: m.fakes[viewer] ?? null,
								},
							]
						: [];
				}),
			};
		}
		const map = current(s);
		if (!map) {
			return head;
		}
		const open = s.step === "reveal";
		const target = mapTarget(ctx, s.round, s.map);
		const covered = ctx.covered(target);
		return {
			...head,
			number: s.maps.filter((m, i) => i <= s.map && !ctx.isDoorman(m.artist)).length,
			ofMaps: s.maps.filter((m) => !ctx.isDoorman(m.artist)).length,
			target,
			covered,
			lines: covered ? [] : map.lines,
			role:
				viewer === map.artist
					? "artist"
					: viewer !== null && map.fakers.includes(viewer)
						? "faker"
						: null,
			picked: (viewer && map.picks[viewer]) ?? null,
			titles: map.options.map((o, k) => ({
				k,
				// Every title can be hidden, the real one too, so this gives nothing away.
				target: titleTarget(ctx, s.round, s.map, k),
				text: titleStyle(isCovered(ctx, s, k) ? o.spare : o.text),
				mine: viewer !== null && o.by === viewer,
				...(open && { real: o.real, by: isCovered(ctx, s, k) ? null : o.by }),
			})),
			...(open && { artist: map.artist, picks: map.picks, gains: score(ctx, s) }),
		};
	},

	scores: (_ctx, s) => s.totals,

	moments: (ctx, s) =>
		s.past.map(({ round, index, map }) => {
			const target = (k: number) => titleTarget(ctx, round, index, k);
			const picks = (k: number) => Object.values(map.picks).filter((x) => x === k).length;
			const answer = map.options.findIndex((o) => o.real);
			return {
				kind: "map" as const,
				by: map.artist,
				lines: map.lines,
				titles: map.options.map((o, k) =>
					titleStyle(!o.real && ctx.covered(target(k)) ? o.spare : o.text),
				),
				real: answer,
				right: picks(answer),
				fakes: map.options.flatMap((o, k) =>
					o.by === null ? [] : [{ by: o.by, text: o.text, picks: picks(k), target: target(k) }],
				),
				target: mapTarget(ctx, round, index),
			};
		}),
};
