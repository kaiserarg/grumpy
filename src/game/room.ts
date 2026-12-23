import { defaultSet, getSet, sets } from "../sets/index.ts";
import { botPlan, personalities } from "./bot.ts";
import { isRude, tidy } from "./filter.ts";
import type { FilterLevel } from "./filter.ts";
import { climb, isDoubleRide, openDoors, pairUp, placesWithDoorman } from "./match.ts";
import type { Match } from "./match.ts";
import { answer, answered, moveAll, nextQuestion, raceOver, startRace, winner } from "./race.ts";
import { settings } from "./settings.ts";
import { lookKeys } from "./types.ts";
import type {
	Action,
	BotMind,
	DoormanReason,
	Env,
	GameContext,
	GameModule,
	GameSet,
	Id,
	Look,
	MatchFacts,
	Pending,
	Person,
	Phase,
} from "./types.ts";
import { isInt, pick, shuffle } from "./util.ts";

const R = settings.room;
const P = settings.phases;

export type Visibility = "public" | "private";
export type MatchKind = "full" | "quick";

export interface ChatLine {
	id: number;
	from: Id;
	text: string;
	at: number;
}

/** Everything about a room, as plain JSON so it can be saved at any moment. */
export interface RoomState {
	version: 1;
	code: string;
	visibility: Visibility;
	createdAt: number;
	setId: string;
	/** Multiplies every timer. 1 is normal, tests use less. */
	speed: number;
	people: Array<Person>;
	hostId: Id | null;
	nextId: number;
	banned: Array<string>;
	phase: Phase;
	kind: MatchKind;
	rule: string | null;
	/** How many bots the host wants, or null to fill the room up. */
	bots: number | null;
	chat: Array<ChatLine>;
	nextChat: number;
	/** Who has hidden what. Enough people hiding a thing covers it for the room. */
	covers: Record<string, Array<Id>>;
	/** Votes to remove someone, keyed by the accused. */
	removeVotes: Record<Id, Array<Id>>;
	match: Match | null;
}

export function createRoom(
	env: Env,
	o: { code: string; visibility: Visibility; setId?: string; speed?: number },
): RoomState {
	return {
		version: 1,
		code: o.code,
		visibility: o.visibility,
		createdAt: env.now,
		setId: o.setId ?? defaultSet,
		speed: o.speed ?? 1,
		people: [],
		hostId: null,
		nextId: 1,
		banned: [],
		phase: { name: "lobby", startedAt: env.now, endsAt: null, hideEnd: false, seq: 0 },
		// Strangers get the short match by default.
		kind: o.visibility === "public" ? "quick" : "full",
		rule: null,
		bots: null,
		chat: [],
		nextChat: 1,
		covers: {},
		removeVotes: {},
		match: null,
	};
}

// ---------- Reading the room ----------

export const setOf = (s: RoomState): GameSet => getSet(s.setId);
export const person = (s: RoomState, id: Id): Person | undefined =>
	s.people.find((p) => p.id === id);
export const isDoorman = (s: RoomState, id: Id): boolean =>
	(person(s, id)?.doorman ?? null) !== null;
export const inMatch = (s: RoomState): boolean =>
	s.match !== null && s.phase.name !== "lobby" && s.phase.name !== "board";
export const isBot = (s: RoomState, id: Id): boolean => person(s, id)?.bot !== undefined;
/** Everyone playing for themselves, the bot included. */
export const realPlayers = (s: RoomState): Array<Id> =>
	(s.match?.players ?? []).filter((id) => !isDoorman(s, id));
/** Only the people. */
export const humans = (s: RoomState): Array<Id> => realPlayers(s).filter((id) => !isBot(s, id));
export const seated = (s: RoomState): Array<Person> => s.people.filter((p) => !p.watching);

/** The bot numbers a host can pick with this many people. */
export function botChoices(people: number): Array<number> {
	const least = Math.max(0, settings.bot.minSeats - people);
	const most = Math.min(settings.bot.most, R.maxPlayers - people);
	return Array.from({ length: Math.max(0, most - least + 1) }, (_, i) => least + i);
}

/** How many bots play with this many people. */
export function botsFor(s: RoomState, people: number): number {
	const choices = botChoices(people);
	// Rooms saved before hosts could choose have no number.
	const wanted = s.bots ?? null;
	return wanted === null || choices.length === 0
		? Math.max(0, settings.bot.fillTo - people)
		: Math.min(Math.max(wanted, choices[0]), choices.at(-1)!);
}

/** The chosen host while they're here, otherwise the first person who is. */
export function host(s: RoomState): Id | null {
	const here = s.people.filter((p) => p.connected && p.doorman !== "removed" && !p.bot);
	if (here.some((p) => p.id === s.hostId)) {
		return s.hostId;
	}
	return (here.find((p) => !p.watching) ?? here[0])?.id ?? null;
}

const filterLevel = (s: RoomState): FilterLevel => settings.wordFilter[s.visibility];
const covered = (s: RoomState, target: string): boolean =>
	(s.covers[target]?.length ?? 0) >= R.coversNeeded;
const ms = (s: RoomState, seconds: number): number => Math.round(seconds * 1000 * s.speed);

function checkText(s: RoomState, value: unknown, max: number): ReturnType<GameContext["text"]> {
	if (typeof value !== "string") {
		return { ok: false, error: "Write something first." };
	}
	const text = tidy(value.slice(0, max * 4));
	if (text === "") {
		return { ok: false, error: "Write something first." };
	}
	if ([...text].length > max) {
		return { ok: false, error: `Keep it under ${max} characters.` };
	}
	if (isRude(text, filterLevel(s))) {
		return { ok: false, error: "The building won't allow that word. Try another." };
	}
	return { ok: true, text };
}

function currentGame(s: RoomState): { module: GameModule; id: string } | null {
	const n = s.match?.games[s.match.index];
	const game = n === undefined ? undefined : setOf(s).games[n];
	return game ? { module: game.module as GameModule, id: game.id } : null;
}

const inGame = (s: RoomState): boolean => s.phase.name.startsWith("game:");

function gameContext(s: RoomState, env: Env): GameContext {
	const m = s.match!;
	return {
		now: env.now,
		random: env.random,
		players: m.players,
		hunts: m.hunts,
		rule: s.rule,
		prefix: `${m.index}:`,
		isDoorman: (id) => isDoorman(s, id),
		isBot: (id) => isBot(s, id),
		covered: (target) => covered(s, target),
		ms: (seconds) => ms(s, seconds),
		text: (value, max) => checkText(s, value, max),
	};
}

function facts(s: RoomState): MatchFacts {
	const m = s.match!;
	return {
		players: m.players,
		moments: m.moments,
		rides: m.rides.filter((r) => r.open),
		name: (id) => person(s, id)?.name ?? "someone",
		isDoorman: (id) => isDoorman(s, id),
		covered: (target) => covered(s, target),
	};
}

// ---------- Moving through the match ----------

function enter(
	s: RoomState,
	env: Env,
	name: string,
	seconds: number | null,
	hideEnd = false,
): void {
	s.phase = {
		name,
		startedAt: env.now,
		endsAt: seconds === null ? null : env.now + ms(s, seconds),
		hideEnd,
		seq: s.phase.seq + 1,
	};
	for (const id of s.match?.players ?? []) {
		if (isDoorman(s, id)) {
			doormanActs(s, env, id);
		}
	}
	for (const { bot } of botsInMatch(s)) {
		bot.plan = null;
	}
	botsThink(s, env);
}

type Bot = Person & { bot: BotMind };
const botsInMatch = (s: RoomState): Array<Bot> =>
	s.people.filter((p): p is Bot => !!p.bot && !!s.match?.players.includes(p.id));

function botThinks(s: RoomState, env: Env, { id, bot }: Bot): void {
	const game = currentGame(s);
	const next =
		inGame(s) && game
			? game.module.bot(gameContext(s, env), s.match!.game, id, bot)
			: botPlan(s, env, id, bot);
	if (next !== "keep") {
		bot.plan = next && { at: env.now + ms(s, next.in), act: next.act };
	}
}
function botsThink(s: RoomState, env: Env): void {
	for (const p of botsInMatch(s)) {
		botThinks(s, env, p);
	}
}

/** Lets one bot do what it planned, once it's time or the people are all waiting for it. */
function botActs(s: RoomState, env: Env): boolean {
	const bots = botsInMatch(s).filter((p) => p.bot.plan);
	if (bots.length === 0) {
		return false;
	}
	const { need, done, early } = pending(s, env);
	const people = need.filter((id) => !isBot(s, id));
	const waiting = early && people.length > 0 && people.every((id) => done.includes(id));
	const p = bots.find(
		({ id, bot }) =>
			env.now >= bot.plan!.at || (waiting && need.includes(id) && !done.includes(id)),
	);
	if (!p) {
		return false;
	}
	const { act: a } = p.bot.plan!;
	p.bot.plan = null;
	actInner(s, env, p, a);
	botThinks(s, env, p);
	return true;
}

function addBot(s: RoomState, env: Env): Id {
	const free = setOf(s).botNames.filter(
		(n) => !s.people.some((p) => p.name.toLowerCase() === n.toLowerCase()),
	);
	const taken = new Set(s.people.map((p) => (p.watching ? null : p.bot?.personality)));
	const id = `p${s.nextId++}`;
	s.people.push({
		id,
		key: "",
		name: free.length > 0 ? pick(env, free) : uniqueName(s, env, "Bot"),
		look: readLook(null, env),
		connected: true,
		leftAt: null,
		missed: 0,
		doorman: null,
		watching: false,
		bot: {
			personality: pick(
				env,
				personalities.filter((x) => !taken.has(x)),
			),
			used: [],
			plan: null,
		},
	});
	return id;
}

function doormanActs(s: RoomState, env: Env, id: Id): void {
	const game = currentGame(s);
	if (inGame(s) && game) {
		game.module.auto(gameContext(s, env), s.match!.game, id);
	}
}

export function canStart(s: RoomState): boolean {
	const n = seated(s).filter((p) => p.connected).length;
	return s.phase.name === "lobby" && n >= R.minPlayers && n <= R.maxPlayers;
}

function startMatch(s: RoomState, env: Env): void {
	s.people = s.people.filter((p) => p.connected && !p.bot);
	for (const p of s.people) {
		Object.assign(p, { missed: 0, doorman: null });
		delete p.out;
	}
	for (let n = botsFor(s, seated(s).length); n > 0; n--) {
		addBot(s, env);
	}
	const players = seated(s).map((p) => p.id);
	s.covers = Object.fromEntries(Object.entries(s.covers).filter(([k]) => k.startsWith("chat:")));
	s.removeVotes = {};
	s.match = {
		players,
		games: setOf(s).games.map((_, i) => i),
		index: -1,
		levels: Object.fromEntries(players.map((id) => [id, 0])),
		hunts: [],
		rides: [],
		moments: [],
		game: null,
		votes: {},
		ready: [],
		result: null,
		race: null,
		winner: null,
		said: shuffle(env, setOf(s).announcements ?? []),
	};
	if (s.kind === "quick") {
		enter(s, env, "pickGames", P.pickGames);
	} else {
		beginGame(s, env);
	}
}

function choosePickedGames(s: RoomState, env: Env): void {
	const m = s.match!;
	const votes = m.games.map((g) => Object.values(m.votes).filter((v) => v.includes(g)).length);
	m.games = shuffle(env, m.games)
		.sort((a, b) => votes[b] - votes[a])
		.slice(0, 2)
		.sort((a, b) => a - b);
}

/** Puts someone else in a seat. They get its floors and hunts. */
function swapSeat(m: Match, from: Id, to: Id): void {
	const swap = (id: Id) => (id === from ? to : id);
	m.players = m.players.map(swap);
	m.levels[to] = m.levels[from];
	m.hunts = m.hunts.map((h) => ({ hunter: swap(h.hunter), target: swap(h.target) }));
}
function emptySeat(m: Match, id: Id): void {
	m.players = m.players.filter((x) => x !== id);
	m.hunts = m.hunts.filter((h) => h.hunter !== id && h.target !== id);
}

/**
 * Settles who plays the next game. People who came back get their seat, people
 * waiting get a bot's or a new one, and while the room should have bots, they
 * take over from the doorman.
 */
function arrangeSeats(s: RoomState, env: Env): void {
	const m = s.match!;
	const sit = (p: Person) => {
		Object.assign(p, { watching: false, missed: 0 });
		delete p.out;
	};
	const ownerOf = (bot: Id) => s.people.find((p) => p.out?.bot === bot);
	/** The bot is gone, but whoever's seat it kept still has those floors. */
	const retire = (bot: Bot) => {
		bot.watching = true;
		bot.bot.plan = null;
		const owner = ownerOf(bot.id);
		if (owner) {
			owner.out = { bot: null };
			m.levels[owner.id] = m.levels[bot.id];
		}
	};

	for (const p of s.people) {
		if (!p.out || !p.connected || p.doorman) {
			continue;
		}
		const keeper = botsInMatch(s).find((b) => b.id === p.out!.bot);
		if (keeper) {
			swapSeat(m, keeper.id, p.id);
		} else if (m.players.length < R.maxPlayers) {
			m.players.push(p.id);
		} else {
			continue;
		}
		sit(p);
		if (keeper) {
			retire(keeper);
		}
	}

	for (const p of s.people) {
		if (!p.watching || !p.connected || p.doorman || p.bot || p.out) {
			continue;
		}
		const bots = botsInMatch(s);
		// Rather one that isn't keeping a seat for somebody.
		const bot = bots.find((b) => !ownerOf(b.id)) ?? bots[0];
		if (bot) {
			swapSeat(m, bot.id, p.id);
			retire(bot);
			sit(p);
			continue;
		}
		if (m.players.length >= R.maxPlayers) {
			const empty = m.players.find((id) =>
				["gone", "removed"].includes(person(s, id)?.doorman ?? ""),
			);
			if (!empty) {
				break;
			}
			emptySeat(m, empty);
			Object.assign(person(s, empty)!, { watching: true, doorman: null });
		}
		m.levels[p.id] = Math.min(...m.players.map((id) => m.levels[id]));
		m.players.push(p.id);
		sit(p);
	}

	const wanted = botsFor(s, humans(s).length);
	for (const bot of botsInMatch(s).slice(wanted)) {
		emptySeat(m, bot.id);
		retire(bot);
	}
	if (wanted === 0) {
		return;
	}
	for (const id of m.players.filter((x) => isDoorman(s, x))) {
		const p = person(s, id)!;
		let bot: Id | null = null;
		if (botsInMatch(s).length < wanted) {
			bot = addBot(s, env);
			swapSeat(m, id, bot);
		} else {
			emptySeat(m, id);
		}
		p.watching = true;
		if (p.doorman !== "removed") {
			p.out = { bot };
		}
	}
}

function beginGame(s: RoomState, env: Env): void {
	const m = s.match!;
	m.hunts = m.hunts.filter((h) => !isDoorman(s, h.hunter) && !isDoorman(s, h.target));
	arrangeSeats(s, env);
	m.game = null;
	m.result = null;
	m.ready = [];
	if (m.index + 1 >= m.games.length) {
		return beginRace(s, env);
	}
	m.index++;
	enter(s, env, "intro", P.intro);
}

function advanceGame(s: RoomState, env: Env): void {
	const game = currentGame(s)!;
	const next = game.module.advance(gameContext(s, env), s.match!.game);
	if (next) {
		enter(s, env, `game:${game.id}:${next.name}`, next.seconds, next.hideEnd);
	} else {
		finishGame(s, env);
	}
}

function finishGame(s: RoomState, env: Env): void {
	const m = s.match!;
	const { module, id } = currentGame(s)!;
	const ctx = gameContext(s, env);
	const scores = module.scores(ctx, m.game);
	const place = placesWithDoorman(scores, ctx.isDoorman);
	m.moments.push(...module.moments(ctx, m.game));
	for (const [by, p] of Object.entries(place)) {
		if (p === 1 && !isDoorman(s, by)) {
			m.moments.push({ kind: "won", by, game: id });
		}
	}
	const { climbed, taken } = climb(m.levels, place, m.hunts, ctx.isDoorman);
	for (const t of taken) {
		if (t.levels > 0) {
			m.moments.push({ kind: "hunt", by: t.hunter, levels: t.levels });
		}
	}
	m.result = { scores, places: place, climbed, taken };
	m.hunts = [];
	m.game = null;
	enter(s, env, "climb", P.climb);
}

const isLastRide = (m: Match): boolean => m.index === m.games.length - 1;
const rideTimes = (s: RoomState): number =>
	isDoubleRide(s.match!.index, isLastRide(s.match!), s.rule) ? settings.trust.lastRideTimes : 1;
const ridesNow = (m: Match) => m.rides.filter((r) => r.n === m.index);

function startRide(s: RoomState, env: Env): void {
	const m = s.match!;
	const stake = settings.trust.bothHold * rideTimes(s);
	const rides = pairUp(
		env,
		m.players,
		m.levels,
		m.rides,
		m.index,
		stake,
		(id) => isDoorman(s, id),
		isLastRide(m) ? humans(s) : [],
	);
	m.rides.push(...rides);
	if (s.rule === "forcedPromises") {
		const lines = setOf(s).promiseLines.flatMap((l, i) => (l.promise ? [i] : []));
		for (const r of rides) {
			for (const id of [r.a, r.b]) {
				if (id && r.b) {
					r.lines[id] = pick(env, lines);
				}
			}
		}
	}
	if (s.rule === "noPromises") {
		enter(s, env, "trust:choice", P.choice);
	} else {
		enter(s, env, "trust:promise", P.promise);
	}
}

function revealRide(s: RoomState, env: Env): void {
	const m = s.match!;
	const rides = ridesNow(m);
	m.hunts = openDoors(rides, rideTimes(s), (id) => isDoorman(s, id));
	for (const r of rides) {
		for (const [id, n] of Object.entries(r.gains)) {
			m.levels[id] += n;
		}
	}
	enter(s, env, "trust:reveal", P.reveal);
}

function beginRace(s: RoomState, env: Env): void {
	const m = s.match!;
	m.race = startRace(m.levels, realPlayers(s), setOf(s).questions(facts(s), env), m.hunts);
	m.hunts = [];
	enter(s, env, "race:places", settings.race.places);
}

function nextRaceStep(s: RoomState, env: Env): void {
	const m = s.match!;
	const race = m.race!;
	const more =
		!raceOver(race, realPlayers(s)) &&
		nextQuestion(
			env,
			race,
			(q) =>
				!isDoorman(s, q.about) &&
				!(q.target && covered(s, q.target)) &&
				// An answer may have left since the questions were built.
				q.options.every((o) => !("player" in o) || !isDoorman(s, o.player)),
		);
	if (more) {
		enter(s, env, "race:question", settings.race.question);
	} else {
		endMatch(s, env);
	}
}

function endMatch(s: RoomState, env: Env): void {
	const m = s.match!;
	m.winner = winner(env, humans(s), m.race?.steps ?? null, m.levels);
	// A match cut short mid-game leaves nothing half-shown behind.
	m.game = null;
	m.hunts = [];
	s.rule = null;
	enter(s, env, "board", s.visibility === "public" ? R.publicBoard : null);
}

function backToLobby(s: RoomState, env: Env): void {
	s.people = s.people.filter((p) => p.connected && p.doorman !== "removed" && !p.bot);
	for (const p of s.people) {
		p.doorman = null;
		p.missed = 0;
		delete p.out;
		p.watching = p.watching && seated(s).length >= R.maxPlayers;
	}
	s.match = null;
	enter(s, env, "lobby", null);
	countdown(s, env);
}

/** Public rooms start on their own once enough people are in. */
function countdown(s: RoomState, env: Env): void {
	if (s.visibility !== "public" || s.phase.name !== "lobby") {
		return;
	}
	const here = seated(s).filter((p) => p.connected).length;
	const wait = R.publicStart[Math.min(here - R.minPlayers, R.publicStart.length - 1)];
	s.phase.endsAt = wait !== undefined && canStart(s) ? env.now + ms(s, wait) : null;
}

/** Leaves the current phase for the next one. */
function step(s: RoomState, env: Env): void {
	const { name } = s.phase;
	if (inGame(s)) {
		return advanceGame(s, env);
	}
	switch (name) {
		case "lobby":
			if (canStart(s)) {
				startMatch(s, env);
			} else {
				s.phase.endsAt = null;
			}
			return;
		case "pickGames":
			choosePickedGames(s, env);
			return beginGame(s, env);
		case "intro":
			s.match!.game = currentGame(s)!.module.start(gameContext(s, env));
			return advanceGame(s, env);
		case "climb":
			return startRide(s, env);
		case "trust:promise":
			return enter(s, env, "trust:choice", P.choice);
		case "trust:choice":
			return revealRide(s, env);
		case "trust:reveal":
			return isLastRide(s.match!) ? beginRace(s, env) : beginGame(s, env);
		case "race:places":
		case "race:move":
			return nextRaceStep(s, env);
		case "race:question":
			moveAll(s.match!.race!, realPlayers(s), (id) => isBot(s, id));
			return enter(s, env, "race:move", settings.race.move);
		case "board":
			return backToLobby(s, env);
		default:
			throw new Error(`No way on from ${name}`);
	}
}

export function pending(s: RoomState, env: Env): Pending {
	const m = s.match;
	const none: Pending = { need: [], done: [], early: false, counts: false };
	if (!m) {
		return none;
	}
	const people = realPlayers(s);
	const game = currentGame(s);
	if (inGame(s) && game) {
		return game.module.pending(gameContext(s, env), m.game);
	}
	switch (s.phase.name) {
		case "pickGames":
			return {
				need: humans(s),
				done: people.filter((id) => m.votes[id]?.length === 2),
				early: true,
				counts: false,
			};
		case "intro":
			return { need: humans(s), done: m.ready, early: true, counts: false };
		case "trust:promise": {
			const riders = new Set(ridesNow(m).flatMap((r) => (r.b ? [r.a, r.b] : [])));
			const need = people.filter((id) => riders.has(id));
			const done = ridesNow(m).flatMap((r) => Object.keys(r.lines));
			// Assigned promises still need time to be read.
			return { need, done, early: s.rule !== "forcedPromises", counts: false };
		}
		case "trust:choice": {
			const riders = new Set(ridesNow(m).flatMap((r) => (r.b ? [r.a, r.b] : [])));
			const need = people.filter((id) => riders.has(id));
			return {
				need,
				done: ridesNow(m).flatMap((r) => Object.keys(r.choices)),
				early: true,
				counts: true,
			};
		}
		case "race:question":
			return {
				need: people,
				done: people.filter((id) => answered(m.race!, id)),
				early: true,
				counts: true,
			};
		default:
			return none;
	}
}

function countMissedTurns(s: RoomState, env: Env): void {
	const p = pending(s, env);
	if (!p.counts) {
		return;
	}
	for (const id of p.need) {
		const who = person(s, id)!;
		// Half an answer, or a drawing nobody handed in, is still taking part.
		if (p.done.includes(id) || who.acted === s.phase.seq) {
			who.missed = 0;
		} else if (++who.missed >= R.missedTurns && !who.bot) {
			takeOver(s, env, who, "idle");
		}
	}
}

function takeOver(s: RoomState, env: Env, p: Person, why: DoormanReason): void {
	if (p.doorman === "removed") {
		return;
	}
	const fresh = p.doorman === null;
	p.doorman = why;
	if (fresh && s.match?.players.includes(p.id)) {
		doormanActs(s, env, p.id);
	}
}

const isDone = (p: Pending): boolean =>
	p.early && p.need.length > 0 && p.need.every((id) => p.done.includes(id));

/** Runs everything that is due. Call it after every action and at `nextAt`. */
export function tick(s: RoomState, env: Env): void {
	for (let i = 0; i < 200; i++) {
		if (!tickOnce(s, env)) {
			return;
		}
	}
	throw new Error(`Stuck in ${s.phase.name}`);
}

function tickOnce(s: RoomState, env: Env): boolean {
	for (const p of s.people) {
		if (p.out && inMatch(s)) {
			continue;
		}
		if (p.connected || p.leftAt === null || env.now < p.leftAt + ms(s, R.disconnectGrace)) {
			continue;
		}
		if (inMatch(s) && !p.watching) {
			if (p.doorman === null || p.doorman === "idle") {
				takeOver(s, env, p, "gone");
				return true;
			}
		} else if (s.phase.name !== "board" || p.watching) {
			dropPerson(s, env, p.id);
			return true;
		}
	}
	if (inMatch(s) && humans(s).length <= R.tooFewPlayers) {
		endMatch(s, env);
		return true;
	}
	if (inMatch(s) && botActs(s, env)) {
		return true;
	}
	const game = currentGame(s);
	if (inGame(s) && game?.module.nextEvent && game.module.onEvent) {
		const ctx = gameContext(s, env);
		const at = game.module.nextEvent(ctx, s.match!.game);
		if (at !== null && at <= env.now) {
			if (game.module.onEvent(ctx, s.match!.game)) {
				step(s, env);
			} else {
				botsThink(s, env);
			}
			return true;
		}
	}
	if (s.phase.endsAt !== null && s.phase.endsAt <= env.now) {
		countMissedTurns(s, env);
		if (inMatch(s) && humans(s).length <= R.tooFewPlayers) {
			endMatch(s, env);
		} else {
			step(s, env);
		}
		return true;
	}
	if (inMatch(s) && isDone(pending(s, env))) {
		countMissedTurns(s, env);
		step(s, env);
		return true;
	}
	return false;
}

/** When `tick` next has something to do, or null if it's waiting for people. */
export function nextAt(s: RoomState, env: Env): number | null {
	const times: Array<number> = [];
	if (s.phase.endsAt !== null) {
		times.push(s.phase.endsAt);
	}
	for (const { bot } of inMatch(s) ? botsInMatch(s) : []) {
		if (bot.plan) {
			times.push(bot.plan.at);
		}
	}
	const game = currentGame(s);
	if (inGame(s) && game?.module.nextEvent) {
		const at = game.module.nextEvent(gameContext(s, env), s.match!.game);
		if (at !== null) {
			times.push(at);
		}
	}
	for (const p of s.people) {
		if (p.connected || p.leftAt === null || (p.out && inMatch(s))) {
			continue;
		}
		const covered = p.doorman === "gone" || p.doorman === "removed";
		const waits = inMatch(s) && !p.watching ? !covered : s.phase.name !== "board" || p.watching;
		if (waits) {
			times.push(p.leftAt + ms(s, R.disconnectGrace));
		}
	}
	// Whole milliseconds, because a clock never reads a fraction of one.
	return times.length > 0 ? Math.ceil(Math.min(...times)) : null;
}

// ---------- People coming and going ----------

function dropPerson(s: RoomState, env: Env, id: Id): void {
	s.people = s.people.filter((p) => p.id !== id);
	if (s.phase.name === "lobby" && !canStart(s)) {
		countdown(s, env);
	}
}

const lookLimit = 63;
function readLook(value: unknown, env: Env): Look {
	const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
	return Object.fromEntries(
		lookKeys.map((k) => [k, isInt(raw[k], 0, lookLimit) ? raw[k] : Math.floor(env.random() * 8)]),
	) as Look;
}

/** "Sam" twice becomes "Sam" and "Sam 4B". */
function uniqueName(s: RoomState, env: Env, name: string): string {
	const taken = (n: string) => s.people.some((p) => p.name.toLowerCase() === n.toLowerCase());
	if (!taken(name)) {
		return name;
	}
	for (;;) {
		const flat = `${name} ${1 + Math.floor(env.random() * 6)}${pick(env, ["A", "B", "C", "D", "E", "F"])}`;
		if (!taken(flat)) {
			return flat;
		}
	}
}

export type JoinResult = { ok: true; id: Id; key: string } | { ok: false; error: string };

export function join(
	s: RoomState,
	env: Env,
	o: { key?: unknown; name?: unknown; look?: unknown; newKey: string },
): JoinResult {
	if (typeof o.key === "string") {
		if (s.banned.includes(o.key)) {
			return { ok: false, error: "The building voted you out of this room." };
		}
		const back = s.people.find((p) => !p.bot && p.key === o.key);
		if (back) {
			comeBack(back);
			if (s.phase.name === "lobby" && s.phase.endsAt === null) {
				countdown(s, env);
			}
			tick(s, env);
			return { ok: true, id: back.id, key: back.key };
		}
	}
	const name = checkText(s, o.name, R.nameLength);
	if (!name.ok) {
		return name;
	}
	if (s.people.filter((p) => !p.bot).length >= R.maxPeople) {
		return { ok: false, error: "This room is full." };
	}
	const id = `p${s.nextId++}`;
	const lobby = s.phase.name === "lobby";
	s.people.push({
		id,
		key: o.newKey,
		name: uniqueName(s, env, name.text),
		look: readLook(o.look, env),
		connected: true,
		leftAt: null,
		missed: 0,
		doorman: null,
		watching: !lobby || seated(s).length >= R.maxPlayers,
	});
	s.hostId ??= id;
	if (lobby) {
		countdown(s, env);
	}
	tick(s, env);
	return { ok: true, id, key: o.newKey };
}

function comeBack(p: Person): void {
	p.connected = true;
	p.leftAt = null;
	p.missed = 0;
	if (p.doorman !== "removed") {
		p.doorman = null;
	}
}

export function disconnect(s: RoomState, env: Env, id: Id): void {
	const p = person(s, id);
	if (!p?.connected) {
		return;
	}
	p.connected = false;
	p.leftAt = env.now;
	if (s.phase.name === "lobby" && !canStart(s)) {
		countdown(s, env);
	}
	tick(s, env);
}

function remove(s: RoomState, env: Env, p: Person): void {
	s.banned.push(p.key);
	delete s.removeVotes[p.id];
	p.connected = false;
	p.leftAt = env.now;
	if (s.match?.players.includes(p.id)) {
		takeOver(s, env, p, "removed");
		p.doorman = "removed";
	} else {
		dropPerson(s, env, p.id);
	}
}

/** Votes needed to remove someone: more than half, not counting them. */
export function votesNeeded(s: RoomState, accused: Id): number {
	const active = s.people.filter(
		(p) => p.id !== accused && p.connected && !p.doorman && !p.watching && !p.bot,
	);
	return Math.floor(active.length / 2) + 1;
}

// ---------- What people can do ----------

/** Runs one action. Returns an error for that person, or null. */
export function act(s: RoomState, env: Env, id: Id, a: Action): string | null {
	const p = person(s, id);
	if (!p || p.doorman === "removed") {
		return "You aren't in this room.";
	}
	// Anything from a player the doorman covers for being idle gives the seat back.
	if (p.doorman !== null) {
		comeBack(p);
	}
	tick(s, env);
	p.acted = s.phase.seq;
	const error = actInner(s, env, p, a);
	tick(s, env);
	return error;
}

function actInner(s: RoomState, env: Env, p: Person, a: Action): string | null {
	const id = p.id;
	const m = s.match;
	const isHost = host(s) === id;
	switch (a.do) {
		case "here":
			return null;
		case "chat": {
			const text = checkText(s, a["text"], R.chatLength);
			if (!text.ok) {
				return text.error;
			}
			s.chat.push({ id: s.nextChat++, from: id, text: text.text, at: env.now });
			for (const old of s.chat.splice(0, s.chat.length - R.chatKept)) {
				delete s.covers[`chat:${old.id}`];
			}
			return null;
		}
		case "hide": {
			const target = a["target"];
			if (typeof target !== "string" || !isTarget(s, target)) {
				return "There's nothing to hide.";
			}
			const list = (s.covers[target] ??= []);
			if (!list.includes(id)) {
				list.push(id);
			}
			return null;
		}
		case "voteRemove": {
			const accused = typeof a["who"] === "string" ? person(s, a["who"]) : undefined;
			if (!accused || accused.id === id || accused.bot || accused.doorman === "removed") {
				return "You can't remove them.";
			}
			if (p.watching) {
				return "Only players can vote someone out.";
			}
			const votes = (s.removeVotes[accused.id] ??= []);
			if (!votes.includes(id)) {
				votes.push(id);
			}
			const active = votes.filter((v) => person(s, v)?.connected && !isDoorman(s, v));
			if (active.length >= votesNeeded(s, accused.id)) {
				remove(s, env, accused);
			}
			return null;
		}
		case "leave":
			p.connected = false;
			p.leftAt = env.now;
			if (inMatch(s) && !p.watching) {
				takeOver(s, env, p, "gone");
			} else if (s.phase.name !== "board") {
				dropPerson(s, env, id);
			}
			return null;
		case "look":
			if (s.phase.name !== "lobby") {
				return "You can change after this match.";
			}
			p.look = readLook(a["look"], env);
			return null;
		case "kind":
			if (!isHost || s.phase.name !== "lobby") {
				return "Only the host can change that.";
			}
			if (a["kind"] !== "full" && a["kind"] !== "quick") {
				return "Pick full or quick.";
			}
			s.kind = a["kind"];
			return null;
		case "bots":
			if (!isHost || s.phase.name !== "lobby") {
				return "Only the host can change that.";
			}
			if (!botChoices(seated(s).filter((p) => p.connected).length).includes(a["bots"] as number)) {
				return "Pick how many bots.";
			}
			s.bots = a["bots"] as number;
			return null;
		case "set":
			if (!isHost || s.phase.name !== "lobby") {
				return "Only the host can change that.";
			}
			if (typeof a["set"] !== "string" || !Object.hasOwn(sets, a["set"])) {
				return "Pick a set.";
			}
			s.setId = a["set"];
			// The winner's house rule stays if this set has it too.
			if (!setOf(s).houseRules.some((r) => r.id === s.rule)) {
				s.rule = null;
			}
			return null;
		case "visibility":
			if (!isHost) {
				return "Only the host can change that.";
			}
			if (a["to"] !== "public" && a["to"] !== "private") {
				return "Pick public or private.";
			}
			if (a["to"] === "public" && !settings.features.publicRooms) {
				return "Public rooms are off.";
			}
			if (s.visibility !== a["to"]) {
				s.visibility = a["to"];
				// Closing only stops new strangers. Everyone already in stays.
				if (s.phase.name === "lobby") {
					s.phase.endsAt = null;
					countdown(s, env);
				}
			}
			return null;
		case "start":
			if (!isHost) {
				return "Only the host can start.";
			}
			if (!canStart(s)) {
				return `You need ${R.minPlayers} to ${R.maxPlayers} players.`;
			}
			startMatch(s, env);
			return null;
		case "rule":
			if (s.phase.name !== "board" || m?.winner !== id) {
				return "Only the winner picks the house rule.";
			}
			if (a["rule"] !== null && !setOf(s).houseRules.some((r) => r.id === a["rule"])) {
				return "Pick a rule.";
			}
			s.rule = a["rule"] as string | null;
			return null;
		case "again":
			if (s.phase.name !== "board" || !isHost) {
				return "Only the host can start a rematch.";
			}
			backToLobby(s, env);
			return null;
	}
	if (!m || p.watching || !m.players.includes(id)) {
		return "You're watching this match.";
	}
	const game = currentGame(s);
	if (inGame(s) && game) {
		return game.module.act(gameContext(s, env), m.game, id, a);
	}
	switch (`${s.phase.name}/${a.do}`) {
		case "pickGames/pickGames": {
			const list = a["games"];
			if (!Array.isArray(list) || list.length > 2 || new Set(list).size !== list.length) {
				return "Pick two games.";
			}
			if (!(list as Array<unknown>).every((g): g is number => m.games.some((x) => x === g))) {
				return "Pick two games.";
			}
			m.votes[id] = list as Array<number>;
			return null;
		}
		case "intro/ready":
			if (!m.ready.includes(id)) {
				m.ready.push(id);
			}
			return null;
		case "trust:promise/promise": {
			const ride = ridesNow(m).find((r) => r.b && (r.a === id || r.b === id));
			if (!ride || s.rule === "forcedPromises") {
				return "You can't choose a line this time.";
			}
			if (!isInt(a["line"], 0, setOf(s).promiseLines.length - 1)) {
				return "Pick a line.";
			}
			ride.lines[id] = a["line"];
			return null;
		}
		case "trust:choice/door": {
			const ride = ridesNow(m).find((r) => r.b && (r.a === id || r.b === id));
			if (!ride) {
				return "You're on your own this time.";
			}
			if (a["choice"] !== "hold" && a["choice"] !== "close") {
				return "Hold or close?";
			}
			ride.choices[id] = a["choice"];
			return null;
		}
		case "race:question/answer":
			return answer(m.race!, id, a);
		default:
			return "That doesn't work right now.";
	}
}

/** Only real things can be hidden, so nobody can fill the room with junk keys. */
function isTarget(s: RoomState, target: string): boolean {
	const chat = /^chat:(\d{1,9})$/.exec(target);
	if (chat) {
		return s.chat.some((c) => c.id === Number(chat[1]));
	}
	const made = /^(\d):([a-z]+)(:\d{1,2}){1,3}$/.exec(target);
	return (
		s.match !== null &&
		made !== null &&
		setOf(s).coverable.includes(made[2]) &&
		Number(made[1]) <= s.match.index
	);
}

/** Live hands and cursors are passed on without being saved. */
export function canSendLive(s: RoomState, id: Id): boolean {
	const live = s.phase.name.endsWith(":steal") || s.phase.name.endsWith(":find");
	return live && s.match !== null && s.match.players.includes(id) && !isDoorman(s, id);
}

export { covered, facts, gameContext, currentGame, inGame, ridesNow };
