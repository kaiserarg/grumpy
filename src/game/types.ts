export type Id = string;

/** A character is seven small numbers. The art decides what they mean. */
export const lookKeys = ["skin", "head", "nose", "eyes", "mouth", "hair", "outfit"] as const;
export type Look = Record<(typeof lookKeys)[number], number>;

/** Time and chance come from outside, so tests can control both. */
export interface Env {
	now: number;
	/** Same contract as Math.random. */
	random: () => number;
}

export interface Hunt {
	hunter: Id;
	target: Id;
}

/** Why the doorman is sitting in for someone. */
export type DoormanReason = "gone" | "idle" | "removed";

export interface Person {
	id: Id;
	/** Private rejoin key. Must never be sent to anyone else. */
	key: string;
	name: string;
	look: Look;
	connected: boolean;
	leftAt: number | null;
	missed: number;
	/** The last phase they did anything in, by number. Doing something is never a missed turn. */
	acted?: number;
	doorman: DoormanReason | null;
	/** In the room but not in the match. */
	watching: boolean;
	/** Only a bot has one. Must never be sent to a browser. */
	bot?: BotMind;
	/**
	 * Set for someone who dropped out and lost their seat until the next game.
	 * `bot` is keeping it warm, or null when the seat sits out.
	 */
	out?: { bot: Id | null };
}

/** How the bot treats people in the elevator. One per match, and never announced. */
export type Personality = "mirror" | "soreLoser" | "coinFlip";

/** What the bot remembers during one match. */
export interface BotMind {
	personality: Personality;
	/** Lines it has already used, by number. */
	used: Array<number>;
	/** The next thing it will do. */
	plan: { at: number; act: Action } | null;
}

/** Something the bot will do in this many seconds. */
export interface BotPlan {
	in: number;
	act: Action;
}

export interface Phase {
	name: string;
	startedAt: number;
	/** null means no limit. */
	endsAt: number | null;
	/** True when the end time itself is a secret, such as the hot water tank. */
	hideEnd: boolean;
	seq: number;
}

/** What a phase is waiting for. */
export interface Pending {
	need: Array<Id>;
	done: Array<Id>;
	/** End the phase as soon as everyone is done. */
	early: boolean;
	/** Doing nothing counts as a missed turn. */
	counts: boolean;
	/** Naming who is still thinking would give a secret away. */
	secret?: boolean;
}

export type Stroke = {
	/** Color slot, not a color. */
	c: number;
	/** Brush slot. */
	b: number;
	/** x0, y0, x1, y1... in poster units. */
	p: Array<number>;
};

/** A line on a transit map: a color slot and the stops, as grid points. */
export interface MapLine {
	c: number;
	p: Array<[number, number]>;
}

/** Things that happened, kept for the final race and the board. */
export type Moment =
	| { kind: "line"; text: string; by: Id; votes: number; target: string }
	| { kind: "label"; text: string; by: Id; target: string }
	| { kind: "package"; by: Id; item: string; good: boolean; others: Array<string>; round: number }
	| { kind: "theft"; by: Id; good: boolean }
	| {
			kind: "pet";
			by: Id;
			vandal: Id | null;
			species: string;
			real: Array<number>;
			options: Array<number>[];
			drawing: Array<Stroke>;
			marks: Array<Stroke>;
			right: number;
			target: string;
	  }
	| { kind: "iced"; by: Id; lost: number }
	| { kind: "firstFlush"; by: Id }
	| { kind: "pitch"; text: string; by: Id; coins: number; target: string }
	| { kind: "thing"; text: string; by: Id; target: string }
	| { kind: "clearance"; text: string; by: Id; others: Array<string>; target: string }
	| { kind: "sat"; by: Id }
	| { kind: "slept"; by: Id }
	| { kind: "stood"; by: Id }
	| { kind: "excuse"; text: string; by: Id; target: string }
	| {
			kind: "trip";
			by: Id;
			/** Both trains, and which one was theirs. */
			places: Array<string>;
			side: number;
			thing: string;
			others: Array<string>;
	  }
	| { kind: "tricked"; by: Id; count: number }
	| {
			kind: "map";
			by: Id;
			lines: Array<MapLine>;
			/** The four titles as they were shown, and which is real. */
			titles: Array<string>;
			real: number;
			right: number;
			fakes: Array<{ by: Id; text: string; picks: number; target: string }>;
			target: string;
	  }
	| { kind: "won"; by: Id; game: string }
	| { kind: "hunt"; by: Id; levels: number };

export interface GamePhase {
	name: string;
	/** null: the game ends it through onEvent. */
	seconds: number | null;
	hideEnd?: boolean;
}

/** What a game can see and use while it runs. */
export interface GameContext extends Env {
	players: Array<Id>;
	hunts: Array<Hunt>;
	rule: string | null;
	/** Prefix that makes cover targets unique in a match. */
	prefix: string;
	isDoorman: (id: Id) => boolean;
	/** A bot plays and scores like a person, but never votes for anyone's writing. */
	isBot: (id: Id) => boolean;
	covered: (target: string) => boolean;
	/** Seconds to milliseconds, at this room's speed. */
	ms: (seconds: number) => number;
	/** Tidies text and checks length and the word filter. */
	text: (value: unknown, max: number) => { ok: true; text: string } | { ok: false; error: string };
}

export type Action = { do: string } & Record<string, unknown>;

/**
 * The agreement every game follows. A game gets the players and hunts, runs its
 * own phases, and hands back a score for each player plus moments to ask about.
 * State must be plain JSON, because the room saves it.
 */
export interface GameModule<S = unknown> {
	id: string;
	start(ctx: GameContext): S;
	/** Moves to the next phase. The first call opens the game, null ends it. */
	advance(ctx: GameContext, s: S): GamePhase | null;
	/** Returns an error message for the player, or null when it worked. */
	act(ctx: GameContext, s: S, id: Id, a: Action): string | null;
	pending(ctx: GameContext, s: S): Pending;
	/** Acts for someone the doorman is covering. */
	auto(ctx: GameContext, s: S, id: Id): void;
	/**
	 * What the bot does next. Asked when a phase starts, after an event inside it
	 * and after each thing the bot does. null: nothing. "keep": the plan stands.
	 * It should only use what `view` shows its seat, except where the settings
	 * give it set odds.
	 */
	bot(ctx: GameContext, s: S, id: Id, mind: BotMind): BotPlan | null | "keep";
	/** Next time something happens inside a phase. */
	nextEvent?(ctx: GameContext, s: S): number | null;
	/** Returns true when the phase is over. */
	onEvent?(ctx: GameContext, s: S): boolean;
	/** What one player may see. null is someone watching. */
	view(ctx: GameContext, s: S, viewer: Id | null): Record<string, unknown>;
	scores(ctx: GameContext, s: S): Record<Id, number>;
	moments(ctx: GameContext, s: S): Array<Moment>;
}

export type QuestionOption =
	| { player: Id }
	| { text: string }
	| { pet: Array<number>; species: string };

export interface Question {
	kind: string;
	text: string;
	about: Id;
	options: Array<QuestionOption>;
	answer: number;
	poster?: Array<Stroke>;
	map?: Array<MapLine>;
	target?: string;
}

export interface Award {
	title: string;
	who: Id;
	text?: string;
	poster?: Array<Stroke>;
	map?: Array<MapLine>;
	amount?: number;
}

/** What a set can read when it builds questions and awards. */
export interface MatchFacts {
	players: Array<Id>;
	moments: Array<Moment>;
	rides: Array<Ride>;
	name: (id: Id) => string;
	isDoorman: (id: Id) => boolean;
	covered: (target: string) => boolean;
}

export interface PromiseLine {
	text: string;
	/** Counts as promising to hold. */
	promise: boolean;
}

/** What this place calls the parts every set shares. */
export interface SetWords {
	level: string;
	levels: string;
	/** The hold-or-close ride. */
	trust: string;
	hold: string;
	close: string;
	held: string;
	closed: string;
	/** What happens to someone with nobody to ride with. */
	alone: string;
	/** Who covers for people who drop out. */
	standIn: string;
	/** The final race, and where it ends. */
	final: string;
	goal: string;
	/** What the winner becomes. */
	winner: string;
}

export interface GameSet {
	id: string;
	games: Array<{
		id: string;
		name: string;
		rule: string;
		/** Skipped with fewer people, or cut short if they leave during it. */
		minPeople?: number;
		// Each game keeps its own state type, which the match never looks into.
		// oxlint-disable-next-line typescript/no-explicit-any
		module: GameModule<any>;
	}>;
	name: string;
	words: SetWords;
	/** One is shown before each game, never twice in a match. */
	announcements?: Array<string>;
	/** What its games let people hide, as the first part of a cover target. */
	coverable: Array<string>;
	promiseLines: Array<PromiseLine>;
	doormanLines: Array<string>;
	botNames: Array<string>;
	houseRules: Array<{ id: string; text: string }>;
	questions(facts: MatchFacts, env: Env): Array<Question>;
	awards(facts: MatchFacts): Array<Award>;
}

export type Choice = "hold" | "close";

export interface Ride {
	/** Which ride of the match, from 0. */
	n: number;
	a: Id;
	/** null: rode alone. */
	b: Id | null;
	lines: Record<Id, number>;
	choices: Record<Id, Choice>;
	gains: Record<Id, number>;
	/** Levels for holding together on this ride. */
	stake: number;
	/** Set once the doors open. */
	open: boolean;
}
