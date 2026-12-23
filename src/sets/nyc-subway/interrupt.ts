import { settings } from "../../game/settings.ts";
import type { GameContext, GameModule, Id, Moment, Pending } from "../../game/types.ts";
import { assignOthers, between, botsJudge, int, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };

const S = settings.interrupt;

interface Thing {
	/** In a random order, so a position never hints at who packed it. */
	by: Id;
	hint: string | null;
	/** Set when a hunter packed it for someone. */
	forTarget: Id | null;
	text: string | null;
	/** Used when nothing was typed. */
	stock: string;
}

interface Pitch {
	by: Id;
	thing: number;
	text: string | null;
	stock: string;
	/** Coins from each player. */
	tips: Record<Id, number>;
}

export interface InterruptState {
	step: "start" | "pack" | "pitch" | "tip" | "salePitch" | "saleTip" | "results";
	/** Every pitch in this carload has been on show. */
	allOut: boolean;
	outAt: number;
	things: Array<Thing>;
	pitches: Array<Pitch>;
	carloads: Array<number>[];
	carload: number;
	/** What the clearance sale sells: a thing's number, or a text when none could be used. */
	sale: { thing: number | null; text: string } | null;
	salePitches: Array<Pitch>;
	best: number | null;
}

const real = (ctx: GameContext): Array<Id> => ctx.players.filter((id) => !ctx.isDoorman(id));
/** Bots can't tell what's funny, so they only get coins when there are too few people. */
const tippers = (ctx: GameContext): Array<Id> =>
	real(ctx).filter((id) => !ctx.isBot(id) || botsJudge(ctx));
const cut = (ctx: GameContext, line: string): string =>
	ctx.rule === "fiveWords" ? line.split(" ").slice(0, 5).join(" ") : line;

const thingText = (t: Thing): string => t.text ?? t.stock;
const thingTarget = (ctx: GameContext, i: number): string => `${ctx.prefix}thing:${i}`;
const pitchTarget = (ctx: GameContext, s: InterruptState, i: number, sale: boolean): string =>
	`${ctx.prefix}pitch:${sale ? s.carloads.length : 0}:${i}`;

const isSale = (s: InterruptState): boolean => s.step === "salePitch" || s.step === "saleTip";
/** The pitches being written or tipped right now, with their numbers. */
const onShow = (s: InterruptState): Array<number> =>
	isSale(s) ? s.salePitches.map((_, i) => i) : (s.carloads[s.carload] ?? []);
const list = (s: InterruptState): Array<Pitch> => (isSale(s) ? s.salePitches : s.pitches);

export const saleCoins = (players: number): number =>
	players <= S.saleCoins.upTo ? S.saleCoins.few : S.saleCoins.many;
const coinsEach = (ctx: GameContext, s: InterruptState): number =>
	isSale(s) ? saleCoins(ctx.players.length) : onShow(s).length;
const placed = (s: InterruptState, id: Id): number =>
	onShow(s).reduce((sum, i) => sum + (list(s)[i].tips[id] ?? 0), 0);
const coinsOn = (p: Pitch): number => Object.values(p.tips).reduce((a, b) => a + b, 0);

/** Coins nobody placed land on random pitches that aren't theirs. */
function scatter(ctx: GameContext, s: InterruptState): void {
	for (const id of tippers(ctx)) {
		const others = onShow(s).filter((i) => list(s)[i].by !== id);
		for (let left = coinsEach(ctx, s) - placed(s, id); left > 0 && others.length > 0; left--) {
			const p = list(s)[pick(ctx, others)];
			p.tips[id] = (p.tips[id] ?? 0) + 1;
		}
	}
}

/** Finds the best and worst seller. Covered things and pitches can be neither. */
function rank(ctx: GameContext, s: InterruptState): void {
	const open = s.pitches.flatMap((p, i) =>
		ctx.covered(pitchTarget(ctx, s, i, false)) || ctx.covered(thingTarget(ctx, p.thing))
			? []
			: [{ thing: p.thing, coins: coinsOn(p) }],
	);
	if (open.length === 0) {
		s.best = null;
		s.sale = { thing: null, text: pick(ctx, content.things) };
		return;
	}
	const coins = open.map((p) => p.coins);
	const one = (n: number) =>
		pick(
			ctx,
			open.filter((p) => p.coins === n),
		).thing;
	s.best = one(Math.max(...coins));
	const worst = one(Math.min(...coins));
	s.sale = { thing: worst, text: thingText(s.things[worst]) };
}

/** A line of text, or an error for the player. */
function pitchLine(ctx: GameContext, value: unknown): { text: string } | string {
	const checked = ctx.text(value, S.pitchLength);
	if (!checked.ok) {
		return checked.error;
	}
	if (ctx.rule === "fiveWords" && checked.text.split(" ").length > 5) {
		return "Five words or fewer.";
	}
	return { text: checked.text };
}

export const interrupt: GameModule<InterruptState> = {
	id: "sorry-to-interrupt",

	start(ctx) {
		const hints = shuffle(ctx, content.bag_hints);
		const stock = shuffle(ctx, content.things);
		const boxes = shuffle(ctx, [
			...ctx.players.map((by, i) => ({ by, hint: hints[i], forTarget: null })),
			...ctx.hunts.map((h) => ({ by: h.hunter, hint: null, forTarget: h.target })),
		]);
		return {
			step: "start",
			allOut: false,
			outAt: 0,
			things: boxes.map((b, i) => ({ ...b, text: null, stock: stock[i] })),
			pitches: [],
			carloads: [],
			carload: -1,
			sale: null,
			salePitches: [],
			best: null,
		};
	},

	advance(ctx, s) {
		const go = (step: InterruptState["step"], seconds: number) => {
			s.step = step;
			return { name: step, seconds };
		};
		const tip = (step: "tip" | "saleTip") => {
			s.step = step;
			const show = onShow(s).length * S.perPitch;
			s.allOut = false;
			s.outAt = ctx.now + ctx.ms(show);
			return go(step, show + (step === "tip" ? S.tip : S.saleTip));
		};
		const nextCarload = () => {
			s.carload++;
			if (s.carload < s.carloads.length) {
				return tip("tip");
			}
			rank(ctx, s);
			const lines = shuffle(
				ctx,
				content.bot.pitches_for_anything.filter((l) => !s.pitches.some((p) => p.stock === l)),
			);
			s.salePitches = shuffle(ctx, ctx.players).map((by, i) => ({
				by,
				thing: s.sale!.thing ?? -1,
				text: null,
				stock: cut(ctx, lines[i]),
				tips: {},
			}));
			return go("salePitch", S.salePitch);
		};
		switch (s.step) {
			case "start":
				return go("pack", ctx.hunts.length > 0 ? S.packHunted : S.pack);
			case "pack": {
				const from = assignOthers(ctx, ctx.players);
				const lines = shuffle(ctx, content.bot.pitches_for_anything);
				s.pitches = shuffle(ctx, ctx.players).map((by, i) => {
					const planted = s.things.findIndex((t) => t.forTarget === by && t.text !== null);
					const usual = s.things.findIndex((t) => t.by === from[by] && t.forTarget === null);
					return {
						by,
						thing: planted >= 0 ? planted : usual,
						text: null,
						stock: lines[i],
						tips: {},
					};
				});
				const all = s.pitches.map((_, i) => i);
				const half = Math.ceil(all.length / 2);
				s.carloads =
					all.length >= S.twoCarloadsFrom ? [all.slice(0, half), all.slice(half)] : [all];
				return go("pitch", S.pitch);
			}
			case "pitch":
				return nextCarload();
			case "tip":
				scatter(ctx, s);
				return nextCarload();
			case "salePitch":
				return tip("saleTip");
			case "saleTip":
				scatter(ctx, s);
				return go("results", S.results);
			case "results":
				return null;
		}
	},

	act(ctx, s, id, a) {
		if ((a.do === "pack" || a.do === "packFor") && s.step === "pack") {
			const thing = s.things.find(
				(t) => t.by === id && (t.forTarget !== null) === (a.do === "packFor"),
			);
			if (!thing) {
				return "You don't have a box to fill.";
			}
			const checked = ctx.text(a["text"], S.thingLength);
			if (!checked.ok) {
				return checked.error;
			}
			thing.text = checked.text;
			return null;
		}
		if (a.do === "pitch" && (s.step === "pitch" || s.step === "salePitch")) {
			const p = list(s).find((x) => x.by === id);
			if (!p) {
				return "You have nothing to sell.";
			}
			const line = pitchLine(ctx, a["text"]);
			if (typeof line === "string") {
				return line;
			}
			p.text = line.text;
			return null;
		}
		if (a.do === "tip" && (s.step === "tip" || s.step === "saleTip")) {
			// The whole split at once, in the order the pitches are shown.
			const coins = a["coins"];
			const show = onShow(s);
			if (!tippers(ctx).includes(id)) {
				return "You don't have any coins.";
			}
			if (!Array.isArray(coins) || coins.length !== show.length) {
				return "Those coins didn't come through.";
			}
			const most = coinsEach(ctx, s);
			if (!coins.every((n): n is number => isInt(n, 0, most))) {
				return "Those coins didn't come through.";
			}
			if (coins.reduce((x, y) => x + y, 0) > most) {
				return `You have ${most} coins.`;
			}
			if (show.some((i, k) => list(s)[i].by === id && coins[k] > 0)) {
				return "You can't tip yourself.";
			}
			show.forEach((i, k) => {
				list(s)[i].tips[id] = coins[k];
			});
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		const base = { early: true, counts: true };
		if (s.step === "pack") {
			// A hunter gets the time to fill their second box too.
			const done = real(ctx).filter((id) => s.things.every((t) => t.by !== id || t.text !== null));
			return { ...base, need: real(ctx), done };
		}
		if (s.step === "pitch" || s.step === "salePitch") {
			const written = list(s).filter((p) => p.text !== null);
			return { ...base, need: real(ctx), done: written.map((p) => p.by) };
		}
		if (s.step === "tip" || s.step === "saleTip") {
			const done = tippers(ctx).filter((id) => placed(s, id) === coinsEach(ctx, s));
			// Nobody moves on before every pitch has been read.
			return { need: tippers(ctx), done, early: s.allOut, counts: true, secret: true };
		}
		return { need: [], done: [], early: false, counts: false };
	},

	// Anything the conductor leaves empty falls back to a stock line.
	auto() {},

	bot(ctx, s, id) {
		const soon = between(ctx, settings.bot.think);
		if (s.step === "pack") {
			const box = s.things.find((t) => t.by === id && t.text === null);
			return (
				(box && {
					in: soon,
					act: { do: box.forTarget === null ? "pack" : "packFor", text: box.stock },
				}) ||
				null
			);
		}
		if (s.step === "pitch" || s.step === "salePitch") {
			const p = list(s).find((x) => x.by === id && x.text === null);
			return p ? { in: soon, act: { do: "pitch", text: cut(ctx, p.stock) } } : null;
		}
		const tipping = s.step === "tip" || s.step === "saleTip";
		if (tipping && tippers(ctx).includes(id) && placed(s, id) === 0) {
			const show = onShow(s);
			const others = show.flatMap((i, k) => (list(s)[i].by === id ? [] : [k]));
			const coins = show.map(() => 0);
			for (let left = coinsEach(ctx, s); left > 0 && others.length > 0; left--) {
				coins[pick(ctx, others)]++;
			}
			// Like everyone else, it waits until every pitch is out.
			return { in: onShow(s).length * S.perPitch + soon, act: { do: "tip", coins } };
		}
		return null;
	},

	nextEvent: (_ctx, s) =>
		(s.step === "tip" || s.step === "saleTip") && !s.allOut ? s.outAt : null,

	onEvent(_ctx, s) {
		s.allOut = true;
		return false;
	},

	view(ctx, s, viewer) {
		const shownThing = (i: number) => {
			const target = thingTarget(ctx, i);
			const covered = ctx.covered(target);
			return { target, covered, text: covered ? null : thingText(s.things[i]) };
		};
		const sale = s.sale && {
			...(s.sale.thing === null
				? { target: "", covered: false, text: s.sale.text }
				: shownThing(s.sale.thing)),
			by: s.sale.thing === null ? null : s.things[s.sale.thing].by,
		};
		const shownPitch = (p: Pitch, i: number, inSale: boolean) => {
			const target = pitchTarget(ctx, s, i, inSale);
			const covered = ctx.covered(target);
			return {
				i,
				target,
				covered,
				text: covered ? null : (p.text ?? cut(ctx, p.stock)),
				...(!inSale && { thing: shownThing(p.thing) }),
			};
		};
		switch (s.step) {
			case "pack": {
				const own = s.things.find((t) => t.by === viewer && t.forTarget === null);
				const extra = s.things.find((t) => t.by === viewer && t.forTarget !== null);
				return own
					? {
							hint: own.hint,
							text: own.text,
							extra: extra ? { for: extra.forTarget, text: extra.text } : null,
						}
					: {};
			}
			case "pitch": {
				const p = s.pitches.find((x) => x.by === viewer);
				return p ? { thing: shownThing(p.thing), text: p.text } : {};
			}
			case "salePitch":
				return { sale, text: s.salePitches.find((x) => x.by === viewer)?.text ?? null };
			case "tip":
			case "saleTip": {
				const inSale = isSale(s);
				const show = onShow(s);
				return {
					...(inSale && { sale }),
					carload: inSale ? 1 : s.carload + 1,
					carloads: inSale ? 1 : s.carloads.length,
					/** When pitch k appears: start + k * each. */
					each: ctx.ms(S.perPitch),
					coins: viewer !== null && tippers(ctx).includes(viewer) ? coinsEach(ctx, s) : 0,
					hat: show.reduce((sum, i) => sum + coinsOn(list(s)[i]), 0),
					pitches: show.map((i) => ({
						...shownPitch(list(s)[i], i, inSale),
						mine: list(s)[i].by === viewer,
						tip: (viewer && list(s)[i].tips[viewer]) ?? 0,
					})),
				};
			}
			case "results": {
				const open = (p: Pitch, i: number, inSale: boolean) => ({
					...shownPitch(p, i, inSale),
					by: p.by,
					coins: coinsOn(p),
				});
				return {
					pitches: s.pitches.map((p, i) => ({
						...open(p, i, false),
						packer: s.things[p.thing].by,
						best: p.thing === s.best,
					})),
					sale,
					salePitches: s.salePitches.map((p, i) => open(p, i, true)),
					scores: interrupt.scores(ctx, s),
				};
			}
			default:
				return {};
		}
	},

	scores(ctx, s) {
		const out: Record<Id, number> = Object.fromEntries(ctx.players.map((id) => [id, 0]));
		for (const p of s.pitches) {
			out[p.by] += coinsOn(p) * S.perCoin;
		}
		for (const p of s.salePitches) {
			out[p.by] += coinsOn(p) * S.perSaleCoin;
		}
		const top = s.best === null ? undefined : s.things[s.best];
		// A hunter's box can win, but the hunter doesn't earn from it.
		if (top && top.forTarget === null) {
			out[top.by] += S.bestSeller;
		}
		return out;
	},

	moments(ctx, s) {
		const out: Array<Moment> = [];
		// A bot sends stock lines too, so those count as nobody's writing.
		const written = (x: { text: string | null; stock: string }): x is { text: string } & typeof x =>
			x.text !== null && x.text !== cut(ctx, x.stock) && x.text !== x.stock;
		for (const inSale of [false, true]) {
			(inSale ? s.salePitches : s.pitches).forEach((p, i) => {
				if (written(p)) {
					out.push({
						kind: "pitch",
						text: p.text,
						by: p.by,
						coins: coinsOn(p),
						target: pitchTarget(ctx, s, i, inSale),
					});
				}
			});
		}
		s.things.forEach((t, i) => {
			// Skip a box that was never opened.
			if (written(t) && s.pitches.some((p) => p.thing === i)) {
				out.push({ kind: "thing", text: t.text, by: t.by, target: thingTarget(ctx, i) });
			}
		});
		const sold = s.sale?.thing ?? null;
		if (sold !== null && written(s.things[sold]) && s.step === "results") {
			const others = [
				...new Set([
					...shuffle(
						ctx,
						s.pitches.flatMap((p) =>
							p.thing === sold || ctx.covered(thingTarget(ctx, p.thing))
								? []
								: [thingText(s.things[p.thing])],
						),
					),
					...content.things.slice(int(ctx, content.things.length - 8)),
				]),
			].filter((x) => x !== s.sale!.text);
			out.push({
				kind: "clearance",
				text: s.sale!.text,
				by: s.things[sold].by,
				others: others.slice(0, 3),
				target: thingTarget(ctx, sold),
			});
		}
		return out;
	},
};
