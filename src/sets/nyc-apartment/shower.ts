import { settings } from "../../game/settings.ts";
import type { GameContext, GameModule, Id, Moment } from "../../game/types.ts";
import { between, range, round1 } from "../../game/util.ts";

const S = settings.shower;

interface Row {
	/** Seconds stayed in, or null for someone who never got in. */
	seconds: number | null;
	iced: boolean;
	bonus: number;
	/** Taken by a hunter's flush. */
	hunted: number;
	/** What the shower added to the score, after the round's multiplier. */
	points: number;
	/** What the ice cost, after the multiplier. */
	lost: number;
}

export interface ShowerState {
	step: "start" | "ready" | "run" | "results";
	/** 0 is the practice shower. */
	index: number;
	holding: Array<Id>;
	exits: Record<Id, number>;
	startedAt: number;
	/** Tank length in ms if nobody flushes. */
	tank: number;
	/** The pipes knock when this much of the tank is left. */
	knockAt: number;
	early: boolean;
	knocked: number | null;
	flushes: Array<{ by: Id; at: number; hit: Id | null }>;
	/** Rounds each player has flushed in. */
	flushed: Record<Id, Array<number>>;
	huntUsed: Array<Id>;
	rows: Record<Id, Row>;
	totals: Record<Id, number>;
	icedCount: Record<Id, number>;
	firstFlush: Id | null;
	worstIce: Record<Id, number>;
}

const showers = 1 + S.rounds * S.roundsOf;
const roundOf = (index: number): number =>
	index === 0 ? -1 : Math.floor((index - 1) / S.roundsOf);

const times = (ctx: GameContext, s: ShowerState): number => {
	const round = roundOf(s.index);
	if (round < 0) {
		return ctx.rule === "practiceCounts" ? 1 : 0;
	}
	return S.roundTimes[round] ?? 1;
};

const drain = (ctx: GameContext, s: ShowerState): number =>
	s.tank * S.flushDrain * (ctx.rule === "bigFlush" ? 2 : 1);

/** When the water runs out, given the flushes so far. */
function emptyAt(ctx: GameContext, s: ShowerState): number {
	let end = s.startedAt + s.tank;
	for (const f of s.flushes) {
		end = Math.max(f.at, end - drain(ctx, s));
	}
	return end;
}

const knockTime = (ctx: GameContext, s: ShowerState): number =>
	Math.max(s.startedAt, emptyAt(ctx, s) - s.knockAt * s.tank);

const inside = (s: ShowerState): Array<Id> => s.holding.filter((id) => s.exits[id] === undefined);
const seconds = (ctx: GameContext, s: ShowerState, at: number): number =>
	round1((at - s.startedAt) / ctx.ms(1));
const lag = S.lagWindow * 1000;

function finish(ctx: GameContext, s: ShowerState): void {
	const factor = times(ctx, s);
	const outs = Object.entries(s.exits);
	const last = Math.max(...outs.map(([, at]) => at));
	const end = emptyAt(ctx, s);
	s.rows = {};
	for (const id of ctx.players) {
		const exit = s.exits[id];
		const row: Row = { seconds: null, iced: false, bonus: 0, hunted: 0, points: 0, lost: 0 };
		if (exit !== undefined) {
			row.seconds = seconds(ctx, s, exit);
			// Exits are whole milliseconds, so allow for rounding at the edge.
			row.bonus = last - exit <= S.tieWindow * 1000 ? S.lastOutBonus : 0;
			const before = row.seconds + row.bonus;
			row.hunted = s.flushes.filter((f) => f.hit === id).length * S.huntFlush;
			row.hunted = round1(Math.min(before, row.hunted));
			row.points = round1((before - row.hunted) * factor);
		} else if (s.holding.includes(id)) {
			row.seconds = seconds(ctx, s, end);
			row.iced = true;
			row.lost = round1(row.seconds * factor);
			if (factor > 0) {
				s.icedCount[id] = (s.icedCount[id] ?? 0) + 1;
				s.worstIce[id] = Math.max(s.worstIce[id] ?? 0, row.lost);
			}
		}
		s.totals[id] = round1((s.totals[id] ?? 0) + row.points);
		s.rows[id] = row;
	}
}

export const shower: GameModule<ShowerState> = {
	id: "shower",

	start: (ctx) => ({
		step: "start",
		index: -1,
		holding: [],
		exits: {},
		startedAt: 0,
		tank: 0,
		knockAt: 0,
		early: false,
		knocked: null,
		flushes: [],
		flushed: {},
		huntUsed: [],
		rows: {},
		totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
		icedCount: {},
		firstFlush: null,
		worstIce: {},
	}),

	advance(ctx, s) {
		if (s.step === "ready") {
			s.step = "run";
			s.startedAt = ctx.now;
			s.tank = Math.round(ctx.ms(range(ctx, S.tankMin, S.tankMax)));
			s.early = ctx.random() >= S.honestKnock.chance;
			const band = s.early ? S.earlyKnock : S.honestKnock;
			s.knockAt = range(ctx, band.from, band.to);
			return { name: "run", seconds: null, hideEnd: true };
		}
		if (s.step === "run") {
			finish(ctx, s);
			s.step = "results";
			return { name: "results", seconds: S.results };
		}
		if (s.index + 1 >= showers) {
			return null;
		}
		s.index++;
		s.step = "ready";
		s.holding = [];
		s.exits = {};
		s.flushes = [];
		s.knocked = null;
		return { name: "ready", seconds: S.ready };
	},

	act(ctx, s, id, a) {
		if (a.do === "hold") {
			if (s.step !== "ready") {
				return "Too late to get in.";
			}
			if (!s.holding.includes(id)) {
				s.holding.push(id);
			}
			return null;
		}
		if (a.do === "release") {
			if (s.step === "ready") {
				s.holding = s.holding.filter((x) => x !== id);
				return null;
			}
			if (s.step !== "run" || !inside(s).includes(id)) {
				return null;
			}
			const claim = typeof a["at"] === "number" && Number.isFinite(a["at"]) ? a["at"] : ctx.now;
			const at = Math.max(
				s.startedAt,
				Math.min(ctx.now, Math.max(ctx.now - lag, Math.round(claim))),
			);
			// Too late. Say nothing, the ice is about to show.
			if (at < emptyAt(ctx, s)) {
				s.exits[id] = at;
			}
			return null;
		}
		if (a.do === "flush") {
			if (s.step !== "run" || s.exits[id] === undefined) {
				return "Get out first.";
			}
			const round = roundOf(s.index);
			if ((s.flushed[id] ?? []).includes(round)) {
				return "You've already flushed this round.";
			}
			if (s.flushes.length >= S.flushesPerShower) {
				return "The pipes can't take another flush.";
			}
			if (ctx.now >= emptyAt(ctx, s)) {
				return null;
			}
			(s.flushed[id] ??= []).push(round);
			let hit: Id | null = null;
			if (round >= 0) {
				s.firstFlush ??= id;
				const hunt = ctx.hunts.find((h) => h.hunter === id);
				if (hunt && !s.huntUsed.includes(id)) {
					s.huntUsed.push(id);
					hit = hunt.target;
				}
			}
			s.flushes.push({ by: id, at: ctx.now, hit });
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s) {
		// Not holding at zero is the missed turn. The shower itself needs nothing.
		const need = s.step === "ready" ? ctx.players.filter((id) => !ctx.isDoorman(id)) : [];
		return { need, done: s.holding, early: false, counts: s.step === "ready" };
	},

	auto(_ctx, s, id) {
		if (s.step === "ready" && !s.holding.includes(id)) {
			s.holding.push(id);
		}
	},

	bot(ctx, s, id) {
		const B = settings.bot.shower;
		if (s.step === "ready") {
			return s.holding.includes(id) ? null : { in: between(ctx, B.getIn), act: { do: "hold" } };
		}
		if (s.step !== "run") {
			return null;
		}
		if (inside(s).includes(id)) {
			if (s.knocked === ctx.now) {
				return { in: between(ctx, B.afterKnock), act: { do: "release" } };
			}
			return ctx.now === s.startedAt
				? { in: between(ctx, B.stay), act: { do: "release" } }
				: "keep";
		}
		const { canFlush, huntFlush } = shower.view(ctx, s, id);
		// Asked again after events, but it only decides once, right as it gets out.
		if (s.exits[id] !== ctx.now) {
			return "keep";
		}
		return canFlush && (huntFlush || ctx.random() < B.flush)
			? { in: between(ctx, B.flushAfter), act: { do: "flush" } }
			: null;
	},

	nextEvent(ctx, s) {
		if (s.step !== "run") {
			return null;
		}
		// Everyone is out, so the next event is right now.
		if (inside(s).length === 0) {
			return ctx.now;
		}
		const at = [emptyAt(ctx, s) + lag];
		if (s.knocked === null) {
			at.push(Math.min(knockTime(ctx, s), emptyAt(ctx, s)));
		}
		const leaves = s.startedAt + ctx.ms(S.doormanLeaves);
		if (inside(s).some(ctx.isDoorman) && leaves < emptyAt(ctx, s)) {
			at.push(leaves);
		}
		return Math.min(...at);
	},

	onEvent(ctx, s) {
		const end = emptyAt(ctx, s);
		const leaves = s.startedAt + ctx.ms(S.doormanLeaves);
		if (ctx.now >= leaves && leaves < end) {
			// If the water ran out before he would leave, the doorman gets iced too.
			// A seat he takes over mid-shower leaves right away.
			for (const id of inside(s)) {
				if (ctx.isDoorman(id)) {
					s.exits[id] = Math.max(leaves, Math.min(ctx.now, end - 1));
				}
			}
		}
		if (s.knocked === null && ctx.now >= knockTime(ctx, s)) {
			s.knocked = ctx.now;
		}
		return inside(s).length === 0 || ctx.now >= end + lag;
	},

	view(ctx, s, viewer) {
		const round = roundOf(s.index);
		const head = {
			practice: round < 0,
			round: round + 1,
			number: round < 0 ? 0 : ((s.index - 1) % S.roundsOf) + 1,
			of: S.roundsOf,
			times: times(ctx, s),
			totals: s.totals,
		};
		if (s.step === "ready") {
			return { ...head, holding: s.holding };
		}
		if (s.step === "run") {
			return {
				...head,
				startedAt: s.startedAt,
				inside: inside(s),
				out: Object.fromEntries(
					Object.entries(s.exits).map(([id, at]) => [id, seconds(ctx, s, at)]),
				),
				knocked: s.knocked,
				flushes: s.flushes.map((f) => f.at),
				canFlush:
					viewer !== null &&
					s.exits[viewer] !== undefined &&
					!(s.flushed[viewer] ?? []).includes(round) &&
					s.flushes.length < S.flushesPerShower,
				huntFlush:
					ctx.hunts.some((h) => h.hunter === viewer) &&
					!s.huntUsed.includes(viewer ?? "") &&
					round >= 0,
			};
		}
		if (s.step === "results") {
			return {
				...head,
				rows: s.rows,
				flushes: s.flushes.map((f) => ({ by: f.by, hit: f.hit })),
				tank: round1(s.tank / ctx.ms(1)),
				earlyKnock: s.early,
			};
		}
		return head;
	},

	scores: (_ctx, s) => s.totals,

	moments(_ctx, s) {
		const out: Array<Moment> = [];
		for (const [by, n] of Object.entries(s.icedCount)) {
			for (let i = 0; i < n; i++) {
				out.push({ kind: "iced", by, lost: i === 0 ? (s.worstIce[by] ?? 0) : 0 });
			}
		}
		if (s.firstFlush) {
			out.push({ kind: "firstFlush", by: s.firstFlush });
		}
		return out;
	},
};
