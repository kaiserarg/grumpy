import {
	botChoices,
	botsFor,
	covered,
	currentGame,
	facts,
	gameContext,
	host,
	inGame,
	pending,
	person,
	ridesNow,
	seated,
	setOf,
	votesNeeded,
} from "./room.ts";
import type { RoomState } from "./room.ts";
import type {
	Award,
	Choice,
	Env,
	Hunt,
	Id,
	Look,
	MapLine,
	Question,
	QuestionOption,
	Stroke,
} from "./types.ts";

export interface PersonView {
	id: Id;
	name: string;
	look: Look;
	connected: boolean;
	doorman: boolean;
	bot: boolean;
	watching: boolean;
	level: number | null;
	removeVotes: number;
	removeNeeded: number;
}

export interface RoomView {
	now: number;
	code: string;
	visibility: "public" | "private";
	setId: string;
	kind: "full" | "quick";
	rule: string | null;
	/** How many bots join at the start, and what the host can pick. */
	bots: number;
	botChoices: Array<number>;
	host: Id | null;
	you: Id | null;
	people: Array<PersonView>;
	phase: { name: string; startedAt: number; endsAt: number | null; seq: number };
	/** Who has locked in, or null when that would give something away. */
	locked: Array<Id> | null;
	chat: Array<{ id: number; from: Id; text: string | null; at: number }>;
	/** Things you hid for yourself. */
	hidden: Array<string>;
	match: {
		players: Array<Id>;
		games: Array<string>;
		index: number;
		hunts: Array<Hunt>;
		result: NonNullable<RoomState["match"]>["result"];
	} | null;
	/** Only what this phase's screen needs. */
	stage: Record<string, unknown>;
}

export interface RideView {
	a: Id;
	b: Id | null;
	lines?: Record<Id, number>;
	choices?: Record<Id, Choice>;
	gains?: Record<Id, number>;
}

export interface TrustRecord {
	held: number;
	closedOn: Array<Id>;
}

export interface QuestionView {
	text: string;
	about: Id;
	options: Array<QuestionOption>;
	poster?: Array<Stroke>;
	map?: Array<MapLine>;
	answer?: number;
}

/** What one person may see. Secrets are left out here, never just hidden on screen. */
export function view(s: RoomState, env: Env, viewer: Id | null): RoomView {
	const m = s.match;
	const wait = pending(s, env);
	const here = seated(s).filter((p) => p.connected && !p.bot).length;
	return {
		now: env.now,
		code: s.code,
		visibility: s.visibility,
		setId: s.setId,
		kind: s.kind,
		rule: s.rule,
		bots: botsFor(s, here),
		botChoices: botChoices(here),
		host: host(s),
		you: viewer,
		people: s.people.map((p) => ({
			id: p.id,
			name: p.name,
			look: p.look,
			connected: p.connected,
			doorman: p.doorman !== null,
			bot: p.bot !== undefined,
			watching: p.watching,
			level: m?.levels[p.id] ?? null,
			removeVotes: s.removeVotes[p.id]?.length ?? 0,
			removeNeeded: votesNeeded(s, p.id),
		})),
		phase: {
			name: s.phase.name,
			startedAt: s.phase.startedAt,
			endsAt: s.phase.hideEnd ? null : s.phase.endsAt,
			seq: s.phase.seq,
		},
		locked: wait.secret ? null : wait.need.filter((id) => wait.done.includes(id)),
		chat: s.chat.map((c) => ({ ...c, text: covered(s, `chat:${c.id}`) ? null : c.text })),
		hidden: viewer ? Object.keys(s.covers).filter((k) => s.covers[k].includes(viewer)) : [],
		match: m && {
			players: m.players,
			games: m.games.map((g) => setOf(s).games[g].id),
			index: m.index,
			hunts: m.hunts,
			result: m.result,
		},
		stage: stage(s, env, viewer),
	};
}

function record(s: RoomState, id: Id): TrustRecord {
	const past = s.match!.rides.filter((r) => r.open && r.b !== null && (r.a === id || r.b === id));
	return {
		held: past.filter((r) => r.choices[id] === "hold").length,
		closedOn: past.filter((r) => r.choices[id] === "close").map((r) => (r.a === id ? r.b! : r.a)),
	};
}

function question(q: Question, open: boolean): QuestionView {
	return {
		text: q.text,
		about: q.about,
		options: q.options,
		...(q.poster && { poster: q.poster }),
		...(q.map && { map: q.map }),
		...(open && { answer: q.answer }),
	};
}

function stage(s: RoomState, env: Env, viewer: Id | null): Record<string, unknown> {
	const m = s.match;
	if (!m) {
		return {};
	}
	const game = currentGame(s);
	if (inGame(s) && game) {
		return game.module.view(gameContext(s, env), m.game, viewer);
	}
	switch (s.phase.name) {
		case "pickGames":
			return { choices: m.games, picked: (viewer && m.votes[viewer]) ?? [] };
		case "intro":
			return { announcement: m.said?.[m.index] ?? null };
		case "trust:promise":
		case "trust:choice":
		case "trust:reveal": {
			const rides = ridesNow(m);
			const open = s.phase.name === "trust:reveal";
			const mine = rides.find((r) => viewer !== null && (r.a === viewer || r.b === viewer));
			const other = mine && (mine.a === viewer ? mine.b : mine.a);
			const last = m.index === m.games.length - 1;
			return {
				last,
				stake: rides[0]?.stake ?? 0,
				rides: rides.map((r) => ({
					a: r.a,
					b: r.b,
					...(open && { lines: r.lines, choices: r.choices, gains: r.gains }),
				})),
				partner: other ?? null,
				// Before the doors open, only the two riders hear each other.
				lines: mine?.lines ?? {},
				choice: (viewer && mine?.choices[viewer]) ?? null,
				partnerRecord: other && s.rule !== "hideRecords" ? record(s, other) : null,
				hunts: open ? m.hunts : [],
			};
		}
		case "race:places":
			return { steps: m.race!.steps };
		case "race:question":
			return {
				steps: m.race!.steps,
				number: m.race!.number,
				question: question(m.race!.question!, false),
				answer: (viewer && m.race!.answers[viewer]) ?? null,
			};
		case "race:move":
			return {
				steps: m.race!.steps,
				number: m.race!.number,
				question: question(m.race!.question!, true),
				answers: m.race!.answers,
				moves: m.race!.moves,
				shoved: m.race!.shoved,
				mostRight: m.race!.mostRight,
			};
		case "board":
			return {
				winner: m.winner,
				steps: m.race?.steps ?? null,
				awards: setOf(s).awards(facts(s)) satisfies Array<Award>,
				names: Object.fromEntries(m.players.map((id) => [id, person(s, id)?.name ?? ""])),
			};
		default:
			return {};
	}
}
