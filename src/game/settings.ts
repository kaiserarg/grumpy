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
		/** Bots join until there are this many players. */
		fillTo: 4,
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
		/** Bots can't judge a joke, so with fewer people than this the game is skipped. */
		minPeople: 3,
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
