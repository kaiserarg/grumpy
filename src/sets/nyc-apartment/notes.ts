import { settings } from "../../game/settings.ts";
import type { GameContext, GameModule, Id, Pending } from "../../game/types.ts";
import { assignOthers, between, botsJudge, isInt, pick, shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };

const S = settings.notes;
const NO_NOTE = "(slams door)";

type Side = "note" | "reply";

interface Fight {
	problem: string;
	author: Id;
	replier: Id;
	note: string | null;
	reply: string | null;
	/** Written by the doorman, so votes for it count for nobody. */
	noteByDoorman: boolean;
	replyByDoorman: boolean;
	votes: Record<Id, Side>;
}

export interface NotesState {
	step: "start" | "write" | "reply" | "vote" | "voteReveal" | "building" | "pick" | "reveal";
	batch: number;
	batches: Array<number>[];
	/** In random order, so a position never hints at who wrote it. */
	fights: Array<Fight>;
	management: string;
	replies: Array<{ by: Id; text: string | null; byDoorman: boolean }>;
	picks: Record<Id, Array<number>>;
}

const real = (ctx: GameContext): Array<Id> => ctx.players.filter((id) => !ctx.isDoorman(id));
/** Bots can't tell what's funny, so they only vote when there are too few people to. */
const voters = (ctx: GameContext): Array<Id> =>
	real(ctx).filter((id) => !ctx.isBot(id) || botsJudge(ctx));
const picksEach = (ctx: GameContext): number => (ctx.players.length <= S.onePickUpTo ? 1 : 2);

/** The fights on the board that this player may vote on. */
const votable = (s: NotesState, id: Id): Array<number> =>
	(s.batches[s.batch] ?? []).filter((i) => s.fights[i].author !== id && s.fights[i].replier !== id);

const shown = (ctx: GameContext, target: string, text: string | null) => {
	const covered = ctx.covered(ctx.prefix + target);
	return { target: ctx.prefix + target, covered, text: covered ? null : (text ?? NO_NOTE) };
};

function countVotes(f: Fight, side: Side): number {
	return Object.values(f.votes).filter((v) => v === side).length;
}
function countPicks(s: NotesState, i: number): number {
	return Object.values(s.picks).filter((list) => list.includes(i)).length;
}

export const notes: GameModule<NotesState> = {
	id: "notes",

	start(ctx) {
		const authors = shuffle(ctx, ctx.players);
		const problems = shuffle(ctx, content.note_problems);
		return {
			step: "start",
			batch: -1,
			batches: [],
			fights: authors.map((author, i) => ({
				problem: problems[i],
				author,
				replier: "",
				note: null,
				reply: null,
				noteByDoorman: false,
				replyByDoorman: false,
				votes: {},
			})),
			management: pick(ctx, content.management_notes),
			replies: [],
			picks: {},
		};
	},

	advance(ctx, s) {
		const nextBatch = () => {
			s.batch++;
			const batch = s.batches[s.batch];
			if (batch) {
				s.step = "vote";
				return { name: "vote", seconds: batch.length > 1 ? S.voteTwo : S.voteOne };
			}
			s.step = "building";
			s.replies = shuffle(ctx, ctx.players).map((by) => ({ by, text: null, byDoorman: false }));
			return { name: "building", seconds: S.building };
		};
		switch (s.step) {
			case "start":
				s.step = "write";
				return { name: "write", seconds: S.write };
			case "write": {
				const answers = assignOthers(
					ctx,
					ctx.players,
					ctx.hunts.map((h) => ({ from: h.hunter, to: h.target })),
				);
				for (const [replier, author] of Object.entries(answers)) {
					s.fights.find((f) => f.author === author)!.replier = replier;
				}
				const size = ctx.players.length >= S.twoFightsFrom ? 2 : 1;
				const order = s.fights.map((_, i) => i);
				for (let i = 0; i < order.length; i += size) {
					s.batches.push(order.slice(i, i + size));
				}
				s.step = "reply";
				return { name: "reply", seconds: S.reply };
			}
			case "reply":
				return nextBatch();
			case "vote":
				s.step = "voteReveal";
				return { name: "voteReveal", seconds: S.voteReveal };
			case "voteReveal":
				return nextBatch();
			case "building":
				s.step = "pick";
				return { name: "pick", seconds: S.pick };
			case "pick":
				s.step = "reveal";
				return { name: "reveal", seconds: S.reveal };
			case "reveal":
				return null;
		}
	},

	act(ctx, s, id, a) {
		const write = (): { text: string } | string => {
			const checked = ctx.text(a["text"], S.length);
			if (!checked.ok) {
				return checked.error;
			}
			if (ctx.rule === "fiveWords" && checked.text.split(" ").length > 5) {
				return "Five words or fewer.";
			}
			return { text: checked.text };
		};
		if (a.do === "write") {
			const f =
				s.step === "write"
					? s.fights.find((x) => x.author === id)
					: s.step === "reply"
						? s.fights.find((x) => x.replier === id)
						: undefined;
			const r = s.step === "building" ? s.replies.find((x) => x.by === id) : undefined;
			if (!f && !r) {
				return "You can't write right now.";
			}
			const w = write();
			if (typeof w === "string") {
				return w;
			}
			if (r) {
				r.text = w.text;
				r.byDoorman = false;
			} else if (f && s.step === "write") {
				f.note = w.text;
				f.noteByDoorman = false;
			} else if (f) {
				f.reply = w.text;
				f.replyByDoorman = false;
			}
			return null;
		}
		if (a.do === "vote" && s.step === "vote") {
			const { fight, side } = a;
			if (!isInt(fight, 0, s.fights.length - 1) || !votable(s, id).includes(fight)) {
				return "You can't vote on that one.";
			}
			if (side !== "note" && side !== "reply") {
				return "Pick the note or the reply.";
			}
			s.fights[fight].votes[id] = side;
			return null;
		}
		if (a.do === "pick" && s.step === "pick") {
			const list = a["picks"];
			if (
				!Array.isArray(list) ||
				list.length > picksEach(ctx) ||
				new Set(list).size !== list.length
			) {
				return "Too many picks.";
			}
			if (
				!list.every((i): i is number => isInt(i, 0, s.replies.length - 1) && s.replies[i].by !== id)
			) {
				return "You can't pick that one.";
			}
			s.picks[id] = list;
			return null;
		}
		return "That doesn't work right now.";
	},

	pending(ctx, s): Pending {
		const people = real(ctx);
		const base = { early: true, counts: true };
		switch (s.step) {
			case "write":
				return {
					...base,
					need: people,
					done: s.fights.filter((f) => f.note !== null).map((f) => f.author),
				};
			case "reply":
				return {
					...base,
					need: people,
					done: s.fights.filter((f) => f.reply !== null).map((f) => f.replier),
				};
			case "vote": {
				const need = voters(ctx).filter((id) => votable(s, id).length > 0);
				const done = need.filter((id) => votable(s, id).every((i) => s.fights[i].votes[id]));
				return { ...base, need, done, secret: true };
			}
			case "building":
				return {
					...base,
					need: people,
					done: s.replies.filter((r) => r.text !== null).map((r) => r.by),
				};
			case "pick":
				return {
					...base,
					need: voters(ctx),
					done: voters(ctx).filter((id) => s.picks[id]?.length === picksEach(ctx)),
				};
			default:
				return { need: [], done: [], early: false, counts: false };
		}
	},

	auto(ctx, s, id) {
		const line = pick(ctx, content.doorman_lines);
		if (s.step === "write") {
			const f = s.fights.find((x) => x.author === id);
			if (f && f.note === null) {
				Object.assign(f, { note: line, noteByDoorman: true });
			}
		} else if (s.step === "reply") {
			const f = s.fights.find((x) => x.replier === id);
			if (f && f.reply === null) {
				Object.assign(f, { reply: line, replyByDoorman: true });
			}
		} else if (s.step === "building") {
			const r = s.replies.find((x) => x.by === id);
			if (r && r.text === null) {
				Object.assign(r, { text: line, byDoorman: true });
			}
		}
	},

	bot(ctx, s, id, mind) {
		const soon = between(ctx, settings.bot.think);
		if (s.step === "vote" && botsJudge(ctx)) {
			const fight = votable(s, id).find((i) => !s.fights[i].votes[id]);
			const side = pick(ctx, ["note", "reply"]);
			return fight === undefined ? null : { in: soon, act: { do: "vote", fight, side } };
		}
		if (s.step === "pick" && botsJudge(ctx) && !s.picks[id]) {
			const others = s.replies.flatMap((r, i) =>
				r.by === id || ctx.covered(`${ctx.prefix}building:${i}`) ? [] : [i],
			);
			const picks = shuffle(ctx, others).slice(0, picksEach(ctx));
			return { in: soon, act: { do: "pick", picks } };
		}
		const { problem, text } = notes.view(ctx, s, id);
		if (!["write", "reply", "building"].includes(s.step) || (text ?? null) !== null) {
			return null;
		}
		const { notes_by_problem: written, replies_and_management_replies: replies } = content.bot;
		let line = s.step === "write" && written.find((n) => n.problem === problem)?.note;
		if (!line) {
			const fresh = replies.flatMap((_, i) => (mind.used.includes(i) ? [] : [i]));
			const i = pick(ctx, fresh);
			mind.used.push(i);
			line = replies[i];
		}
		if (ctx.rule === "fiveWords") {
			line = line.split(" ").slice(0, 5).join(" ");
		}
		return { in: soon, act: { do: "write", text: line } };
	},

	view(ctx, s, viewer) {
		const fightView = (i: number, open: boolean) => {
			const f = s.fights[i];
			return {
				i,
				problem: f.problem,
				note: shown(ctx, `note:${i}`, f.note),
				reply: shown(ctx, `reply:${i}`, f.reply),
				mine: viewer === f.author ? "note" : viewer === f.replier ? "reply" : null,
				vote: (viewer && f.votes[viewer]) ?? null,
				...(open && {
					author: f.author,
					replier: f.replier,
					votes: { note: countVotes(f, "note"), reply: countVotes(f, "reply") },
				}),
			};
		};
		switch (s.step) {
			case "write": {
				const f = s.fights.find((x) => x.author === viewer);
				return f ? { problem: f.problem, text: f.note } : {};
			}
			case "reply": {
				const i = s.fights.findIndex((x) => x.replier === viewer);
				const f = s.fights[i];
				return f
					? { problem: f.problem, note: shown(ctx, `note:${i}`, f.note), text: f.reply }
					: {};
			}
			case "vote":
			case "voteReveal":
				return {
					fights: (s.batches[s.batch] ?? []).map((i) => fightView(i, s.step === "voteReveal")),
					number: s.batch + 1,
					of: s.batches.length,
				};
			case "building":
				return {
					management: s.management,
					text: s.replies.find((r) => r.by === viewer)?.text ?? null,
				};
			case "pick":
			case "reveal":
				return {
					management: s.management,
					picks: picksEach(ctx),
					picked: (viewer && s.picks[viewer]) ?? [],
					replies: s.replies.map((r, i) => ({
						i,
						...shown(ctx, `building:${i}`, r.text),
						mine: r.by === viewer,
						...(s.step === "reveal" && { by: r.by, votes: countPicks(s, i) }),
					})),
					...(s.step === "reveal" && { scores: notes.scores(ctx, s) }),
				};
			default:
				return {};
		}
	},

	scores(ctx, s) {
		const out: Record<Id, number> = Object.fromEntries(ctx.players.map((id) => [id, 0]));
		for (const f of s.fights) {
			if (!f.noteByDoorman) {
				out[f.author] += countVotes(f, "note") * S.pointsPerVote;
			}
			if (!f.replyByDoorman && f.replier) {
				out[f.replier] += countVotes(f, "reply") * S.pointsPerVote;
			}
		}
		s.replies.forEach((r, i) => {
			if (!r.byDoorman) {
				out[r.by] += countPicks(s, i) * S.pointsPerPick;
			}
		});
		return out;
	},

	moments(ctx, s) {
		const lines = [
			...s.fights.flatMap((f, i) => [
				{
					text: f.noteByDoorman ? null : f.note,
					by: f.author,
					votes: countVotes(f, "note"),
					target: `note:${i}`,
				},
				{
					text: f.replyByDoorman ? null : f.reply,
					by: f.replier,
					votes: countVotes(f, "reply"),
					target: `reply:${i}`,
				},
			]),
			...s.replies.map((r, i) => ({
				text: r.byDoorman ? null : r.text,
				by: r.by,
				votes: countPicks(s, i),
				target: `building:${i}`,
			})),
		];
		return lines.flatMap((l) =>
			l.text === null
				? []
				: [
						{
							kind: "line" as const,
							text: l.text,
							by: l.by,
							votes: l.votes,
							target: ctx.prefix + l.target,
						},
					],
		);
	},
};
