import { settings } from "../../game/settings.ts";
import type { Env, GameContext, GameModule, Id, Moment, Pending } from "../../game/types.ts";
import { between, isInt, pick, round1, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };

const S = settings.packages;
const NO_LABEL = "(no comment)";
const SAME_CLUE = "Something inside is moving";

interface Box {
	owner: Id;
	clue: string;
	item: string;
	good: boolean;
	label: string | null;
	byDoorman: boolean;
}

export interface PackagesState {
	step: "start" | "look" | "label" | "steal" | "open";
	round: number;
	deliveries: Array<Box>[];
	/** Box number each player has a hand on, per delivery. */
	hands: Array<Record<Id, number>>;
	/** What a hunter found out: the box and whether it's good. */
	peeks: Record<Id, { round: number; box: number; good: boolean }>;
	totals: Record<Id, number>;
	gains: Record<Id, number>;
}

/**
 * Who gets good packages in which delivery. Half the players get two good and
 * one nasty, the rest the other way round, and every delivery is close to half.
 */
export function dealKinds(env: Env, players: ReadonlyArray<Id>): Record<Id, Array<boolean>> {
	const n = players.length;
	const rounds = S.deliveryTimes.length;
	for (let tries = 0; ; tries++) {
		const order = shuffle(env, players);
		const lucky = env.random() < 0.5 ? Math.floor(n / 2) : Math.ceil(n / 2);
		const kinds = Object.fromEntries(
			order.map((id, i) => {
				const odd = Math.floor(env.random() * rounds);
				const good = i < lucky;
				return [id, Array.from({ length: rounds }, (_, r) => (r === odd ? !good : good))];
			}),
		);
		const counts = Array.from(
			{ length: rounds },
			(_, r) => players.filter((id) => kinds[id][r]).length,
		);
		const close = counts.every((c) => c >= Math.floor(n / 2) && c <= Math.ceil(n / 2));
		const mixed = counts.every((c) => c > 0 && c < n);
		if (close || (tries > 2000 && mixed)) {
			return kinds;
		}
	}
}

function deal(ctx: GameContext): Array<Box>[] {
	const kinds = dealKinds(ctx, ctx.players);
	const used = new Set<string>();
	return S.deliveryTimes.map((_, r) => {
		const clues = shuffle(ctx, content.packages);
		return shuffle(ctx, ctx.players).map((owner, i) => {
			const group = clues[i];
			const good = kinds[owner][r];
			const item = pick(
				ctx,
				(good ? group.good : group.nasty).filter((x) => !used.has(x)),
			);
			used.add(item);
			return {
				owner,
				clue: ctx.rule === "sameClue" ? SAME_CLUE : group.clue,
				item,
				good,
				label: null,
				byDoorman: false,
			};
		});
	});
}

const boxes = (s: PackagesState): Array<Box> => s.deliveries[s.round] ?? [];
const hands = (s: PackagesState): Record<Id, number> => s.hands[s.round] ?? {};
const thieves = (s: PackagesState, box: number): Array<Id> =>
	Object.entries(hands(s))
		.filter(([, b]) => b === box)
		.map(([id]) => id);

const randomBox = (ctx: GameContext, s: PackagesState, id: Id): number =>
	pick(
		ctx,
		boxes(s).flatMap((b, i) => (b.owner === id ? [] : [i])),
	);

function open(ctx: GameContext, s: PackagesState): void {
	for (const id of ctx.players) {
		hands(s)[id] ??= randomBox(ctx, s, id);
	}
	const times = S.deliveryTimes[s.round] ?? 1;
	const gains: Record<Id, number> = Object.fromEntries(ctx.players.map((id) => [id, 0]));
	boxes(s).forEach((box, i) => {
		const took = thieves(s, i);
		if (box.good) {
			if (took.length === 0) {
				gains[box.owner] += S.good * times;
			}
			for (const id of took) {
				gains[id] += round1(S.good / took.length) * times;
			}
		} else {
			gains[box.owner] += S.nasty * took.length * times;
			for (const id of took) {
				gains[id] -= S.nasty * times;
			}
		}
	});
	for (const id of ctx.players) {
		gains[id] = round1(gains[id]);
		s.totals[id] = round1(s.totals[id] + gains[id]);
	}
	s.gains = gains;
}

export const packages: GameModule<PackagesState> = {
	id: "packages",

	start: (ctx) => ({
		step: "start",
		round: -1,
		deliveries: deal(ctx),
		hands: S.deliveryTimes.map(() => ({})),
		peeks: {},
		totals: Object.fromEntries(ctx.players.map((id) => [id, 0])),
		gains: {},
	}),

	advance(ctx, s) {
		switch (s.step) {
			case "start":
			case "open":
				if (s.round + 1 >= S.deliveryTimes.length) {
					return null;
				}
				s.round++;
				s.step = "look";
				return { name: "look", seconds: S.look };
			case "look":
				s.step = "label";
				return { name: "label", seconds: S.label };
			case "label":
				s.step = "steal";
				return { name: "steal", seconds: ctx.players.length >= S.bigFrom ? S.stealBig : S.steal };
			case "steal":
				open(ctx, s);
				s.step = "open";
				return { name: "open", seconds: S.open };
		}
	},

	act(ctx, s, id, a) {
		if (a.do === "label" && s.step === "label") {
			const checked = ctx.text(a["text"], S.length);
			if (!checked.ok) {
				return checked.error;
			}
			const box = boxes(s).find((b) => b.owner === id);
			if (!box) {
				return "You don't have a package.";
			}
			box.label = checked.text;
			box.byDoorman = false;
			return null;
		}
		if (a.do === "take" && s.step === "steal") {
			const box = a["box"];
			if (!isInt(box, 0, boxes(s).length - 1)) {
				return "Pick a package.";
			}
			if (boxes(s)[box].owner === id) {
				return "That one's yours. Take someone else's.";
			}
			hands(s)[id] = box;
			return null;
		}
		if (a.do === "peek" && s.step === "steal") {
			const hunt = ctx.hunts.find((h) => h.hunter === id);
			if (!hunt) {
				return "You aren't hunting anyone.";
			}
			if (s.peeks[id]) {
				return "You've already looked.";
			}
			const box = boxes(s).findIndex((b) => b.owner === hunt.target);
			if (box < 0) {
				return "They don't have a package.";
			}
			s.peeks[id] = { round: s.round, box, good: boxes(s)[box].good };
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		const people = ctx.players.filter((id) => !ctx.isDoorman(id));
		if (s.step === "label") {
			const done = boxes(s)
				.filter((b) => b.label !== null)
				.map((b) => b.owner);
			return { need: people, done, early: true, counts: true };
		}
		// Hands can move until zero, so stealing never ends early.
		if (s.step === "steal") {
			return { need: people, done: Object.keys(hands(s)), early: false, counts: true };
		}
		return { need: [], done: [], early: false, counts: false };
	},

	auto(ctx, s, id) {
		if (s.step === "label") {
			const box = boxes(s).find((b) => b.owner === id);
			if (box && box.label === null) {
				Object.assign(box, { label: box.item, byDoorman: true });
			}
		} else if (s.step === "steal") {
			hands(s)[id] ??= randomBox(ctx, s, id);
		}
	},

	bot(ctx, s, id) {
		const B = settings.bot;
		if (s.step === "label") {
			const box = boxes(s).find((b) => b.owner === id);
			if (!box || box.label !== null) {
				return null;
			}
			const says = box.good === ctx.random() < B.packages.truth ? "says_good" : "says_nasty";
			// Under the "same clue" rule no clue fits, so any line will do.
			const group =
				content.packages.find((p) => p.clue === box.clue) ?? pick(ctx, content.packages);
			const text = pick(ctx, group.bot_labels[says]);
			return { in: between(ctx, B.think), act: { do: "label", text } };
		}
		if (s.step !== "steal" || hands(s)[id] !== undefined) {
			return null;
		}
		const { canPeek, peek } = packages.view(ctx, s, id) as {
			canPeek: boolean;
			peek: { box: number; good: boolean } | null;
		};
		if (canPeek) {
			return { in: between(ctx, B.packages.peekAfter), act: { do: "peek" } };
		}
		let box = randomBox(ctx, s, id);
		while (peek && !peek.good && box === peek.box) {
			box = randomBox(ctx, s, id);
		}
		return {
			in: between(ctx, B.think),
			act: { do: "take", box: peek?.good ? peek.box : box },
		};
	},

	view(ctx, s, viewer) {
		const peek = viewer ? s.peeks[viewer] : undefined;
		const mine = boxes(s).findIndex((b) => b.owner === viewer);
		const box = boxes(s)[mine];
		const head = {
			round: s.round + 1,
			of: S.deliveryTimes.length,
			times: S.deliveryTimes[s.round] ?? 1,
			totals: s.totals,
			mine: box
				? { box: mine, clue: box.clue, item: box.item, good: box.good, label: box.label }
				: null,
		};
		if (s.step !== "steal" && s.step !== "open") {
			return head;
		}
		return {
			...head,
			boxes: boxes(s).map((b, i) => {
				const target = `${ctx.prefix}label:${s.round}:${i}`;
				const covered = ctx.covered(target);
				return {
					i,
					owner: b.owner,
					clue: b.clue,
					target,
					covered,
					label: covered ? null : (b.label ?? NO_LABEL),
					...(s.step === "open" && { item: b.item, good: b.good, thieves: thieves(s, i) }),
				};
			}),
			hands: hands(s),
			canPeek: ctx.hunts.some((h) => h.hunter === viewer) && !peek,
			peek: peek?.round === s.round ? { box: peek.box, good: peek.good } : null,
			...(s.step === "open" && { gains: s.gains }),
		};
	},

	scores: (_ctx, s) => s.totals,

	moments(ctx, s) {
		const out: Array<Moment> = [];
		s.deliveries.forEach((list, r) => {
			list.forEach((b, i) => {
				if (b.label !== null && !b.byDoorman) {
					out.push({
						kind: "label",
						text: b.label,
						by: b.owner,
						target: `${ctx.prefix}label:${r}:${i}`,
					});
				}
				if (r === s.deliveries.length - 1) {
					const others = shuffle(
						ctx,
						content.packages.flatMap((p) => [...p.good, ...p.nasty]).filter((x) => x !== b.item),
					).slice(0, 3);
					out.push({ kind: "package", by: b.owner, item: b.item, good: b.good, others, round: r });
				}
			});
			for (const [by, box] of Object.entries(s.hands[r] ?? {})) {
				out.push({ kind: "theft", by, good: list[box].good });
			}
		});
		return out;
	},
};
