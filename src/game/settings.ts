/**
 * Every number that a playtest might change. Times are in seconds.
 * Nothing else in the code should hard-code a score or a timer.
 */
export const settings = {
	/** Working title. The final name and domain aren't decided. */
	siteName: "grumpy",

	/** Switches for choices that are still open. */
	features: {
		/** Lets a host open their room to strangers. Rooms are private otherwise. */
		publicRooms: true,
	},

	room: {
		/** People needed to start. Bots fill the room up to `bot.fillTo`. */
		minPlayers: 2,
		maxPlayers: 8,
		/** Players plus people watching. */
		maxPeople: 16,
		nameLength: 14,
		chatLength: 140,
		chatKept: 50,
		/** A public room starts this long after the 2nd, 3rd and 4th person or later. */
		publicStart: [60, 45, 20],
		/** A public room goes back to the lobby this long after a match. */
		publicBoard: 60,
		/** The doorman takes over after this long without a connection. */
		disconnectGrace: 20,
		/** ...or after this many missed turns in a row. */
		missedTurns: 2,
		/** The match ends when only this many people are left. */
		tooFewPlayers: 1,
		/** Hours a room is kept after the last person leaves. */
		keepHours: 24,
		coversNeeded: 2,
	},

	/** The bots' odds. Not playtested yet. `[a, b]` is a random time between a and b. */
	bot: {
		/** Bots join until there are this many players, unless the host picks a number. */
		fillTo: 4,
		/** The most bots a host can pick. */
		most: 2,
		/** Every game needs this many players, so a host can't pick fewer bots than that. */
		minSeats: 3,
		/** With fewer people than this, bots tip pitches too, at random. */
		judgeBelow: 3,
		/** Thinking time. It never keeps people waiting once they're all done. */
		think: [3, 8],
		/** How often the "coin flip" personality closes after promising to hold. */
		lies: 0.5,
		shower: {
			getIn: [0.3, 1.5],
			stay: [5, 9],
			afterKnock: [0.5, 3],
			flush: 0.2,
			flushAfter: [0.3, 1.2],
		},
		packages: { truth: 0.5, peekAfter: [0.5, 1.5] },
		pets: {
			/** Features it gets wrong in its own drawing, at least and at most. */
			wrong: [1, 2],
			picksReal: 0.5,
			picksDecoy: 0.25,
		},
		race: { right: 0.5, run: 0.2 },
		seats: { choose: [1, 5], cutAfter: [0.3, 1.5], stays: 0.5, sleeps: 0.5 },
		trains: { truth: 0.5, peekAfter: [0.5, 1.5] },
		maps: { picksReal: 0.5 },
	},

	/** "strict" blocks swearing and slurs, "slurs" only blocks slurs. */
	wordFilter: { public: "strict", private: "slurs" } as const,

	phases: {
		pickGames: 15,
		intro: 12,
		climb: 8,
		promise: 10,
		choice: 8,
		reveal: 8,
	},

	climb: { byPlace: [8, 6, 5, 4, 3], rest: 2 },
	trust: { bothHold: 2, betray: 4, bothClose: 0, alone: 2, onDoorman: 2, lastRideTimes: 2 },
	hunt: { steal: 3 },

	notes: {
		write: 45,
		reply: 40,
		voteOne: 18,
		voteTwo: 24,
		voteReveal: 5,
		building: 35,
		pick: 25,
		reveal: 12,
		length: 140,
		/** Fights go up two at a time from this many players. */
		twoFightsFrom: 6,
		/** Up to this many players, everyone picks one favorite, otherwise two. */
		onePickUpTo: 5,
		pointsPerVote: 1,
		pointsPerPick: 2,
		/** Each side of a fight that nobody is free to judge. */
		pointsUnjudged: 1,
	},

	shower: {
		ready: 3,
		results: 6,
		tankMin: 3,
		tankMax: 14,
		roundsOf: 4,
		rounds: 2,
		honestKnock: { chance: 0.65, from: 0.15, to: 0.5 },
		earlyKnock: { from: 0.5, to: 0.9 },
		flushDrain: 0.15,
		flushesPerShower: 2,
		huntFlush: 2,
		lastOutBonus: 3,
		/** Exits this close together share the bonus. */
		tieWindow: 0.1,
		/** How far back the room trusts a browser's "I let go" time. */
		lagWindow: 0.15,
		doormanLeaves: 4,
		roundTimes: [1, 2],
	},

	packages: {
		look: 5,
		label: 25,
		steal: 15,
		stealBig: 22,
		bigFrom: 7,
		open: 18,
		length: 80,
		deliveryTimes: [1, 1, 2],
		good: 6,
		nasty: 2,
	},

	pets: {
		look: [6, 4],
		draw: 40,
		ruin: 20,
		find: 12,
		reveal: 8,
		/** Two rounds up to this many players, otherwise one. */
		twoRoundsUpTo: 5,
		colors: 3,
		brushes: [10, 30],
		canvas: { width: 800, height: 1000 },
		/** Share of the poster that the vandal's ink can cover. */
		ink: 0.15,
		finder: 1,
		artist: 1,
		vandal: 2,
	},

	interrupt: {
		pack: 25,
		packHunted: 35,
		pitch: 40,
		/** Each pitch gets this long to appear, then everyone finishes tipping. */
		perPitch: 3,
		tip: 22,
		salePitch: 35,
		saleTip: 20,
		results: 10,
		thingLength: 40,
		pitchLength: 90,
		/** Pitches go up in two carloads from this many players. */
		twoCarloadsFrom: 6,
		/** Clearance coins: `few` up to this many players, otherwise `many`. */
		saleCoins: { few: 2, upTo: 5, many: 3 },
		perCoin: 1,
		perSaleCoin: 2,
		bestSeller: 2,
	},

	seats: {
		stand: 10,
		doors: 5,
		grandma: 8,
		/** Her first visit, while people read the rules. */
		grandmaFirst: 14,
		answer: 4,
		/** One per stop. */
		stopTimes: [1, 1, 1, 1, 2, 2],
		/** Strangers, by number of players. */
		strangers: { 3: 2, 4: 3, 5: 3, 6: 4, 7: 5, 8: 5 } as Record<number, number>,
		/** Chance of leaving at a stranger's 1st, 2nd, 3rd and 4th stop. */
		leaves: [0.25, 0.45, 0.7, 1],
		/** Share of the first strangers who have already been there for a stop. */
		alreadyThere: 1 / 3,
		/** How often each habit shows a sign, when leaving and when staying. */
		habits: { honest: [0.9, 0.05], fidgety: [0.9, 0.8], still: [0.05, 0.05] },
		alone: 3,
		tie: 2,
		stoodUp: 1,
		pointed: 1,
		/** Sitters it takes for grandma to come, and to stand up for her. */
		grandmaNeeds: { sitters: 2, stand: 1 },
		twoGrandmas: { sitters: 3, stand: 2 },
		/** A hunter can cut in line this long into Stand. */
		cut: 6,
	},

	trains: {
		ticket: 6,
		explain: 30,
		follow: 30,
		doors: 14,
		length: 70,
		rideTimes: [1, 1, 2],
		/** Things that suit the other train: `few` below this many players, otherwise `many`. */
		misleading: { few: 1, from: 6, many: 2 },
		sameTrain: 3,
		tricked: 2,
		joined: 1,
		followersCounted: 3,
	},

	maps: {
		try: 10,
		draw: 60,
		rename: 30,
		read: 12,
		reveal: 6,
		/** Two rounds up to this many players, otherwise one. */
		twoRoundsUpTo: 4,
		grid: { width: 32, height: 20 },
		lines: 5,
		/** For a hunted artist, or everyone under the "three lines" rule. */
		fewLines: 3,
		stops: [2, 8],
		length: 40,
		fakers: 2,
		/** A fake this many letters away from a title on the map is sent back. */
		tooClose: 2,
		finder: 1,
		artist: 2,
		faker: 2,
	},

	race: {
		places: 6,
		question: 12,
		move: 6,
		goal: 12,
		leaderStart: 5,
		levelsPerStep: 8,
		walk: 1,
		run: 2,
		bet: 2,
		shove: 1,
		maxQuestions: 14,
	},

	live: { perSecond: 5 },
};

export type Settings = typeof settings;
