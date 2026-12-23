import type { Award, Env, GameSet, MatchFacts, Question } from "../../game/types.ts";
import { settings } from "../../game/settings.ts";
import content from "./content.json" with { type: "json" };
import {
	allowed,
	asker,
	best,
	biggestBetrayal,
	longestHunt,
	of,
	only,
	tally,
	unique,
} from "../shared.ts";
import type { Of } from "../shared.ts";
import { notes } from "./notes.ts";
import { packages } from "./packages.ts";
import { pets } from "./pets.ts";
import { shower } from "./shower.ts";

/** Elevator lines that count as promising to hold the door. */
const promises = new Set([
	"I'll hold, I swear.",
	"You can trust me.",
	"I have never closed a door in my life.",
	"My finger slipped last time.",
	"I'll hold if you hold.",
	"We're a team.",
]);

const houseRules = [
	"noPromises",
	"forcedPromises",
	"fiveWords",
	"bigFlush",
	"oneColor",
	"firstRideDouble",
	"sameClue",
	"hideRecords",
	"moreInk",
	"practiceCounts",
];

/** The fake marks, unless the room covered them. */
const visibleMarks = (facts: MatchFacts, p: Of<"pet">) =>
	facts.covered(p.target.replace("poster", "marks")) ? [] : p.marks;

function questions(facts: MatchFacts, env: Env): Array<Question> {
	const { who, list, doors, wins, done } = asker(facts, env);
	const { name } = facts;

	for (const l of unique(of(facts, "line"))) {
		if (l.votes > 0) {
			who("line", `Who wrote this? “${l.text}”`, l.by, { target: l.target });
		}
	}
	for (const l of unique(of(facts, "label"))) {
		who("label", `Who labeled their package “${l.text}”?`, l.by, { target: l.target });
	}
	for (const p of of(facts, "package")) {
		list(
			"package",
			`What was really in ${name(p.by)}’s last package?`,
			p.by,
			[p.item, ...p.others].map((text) => ({ text })),
			(o) => "text" in o && o.text === p.item,
		);
	}
	for (const p of of(facts, "pet")) {
		const marks = visibleMarks(facts, p);
		const poster = [...p.drawing, ...marks];
		list(
			"pet",
			`Which one was ${name(p.by)}’s real ${p.species}?`,
			p.by,
			p.options.map((pet) => ({ pet, species: p.species })),
			(o) => "pet" in o && o.pet.join() === p.real.join(),
			{ target: p.target },
		);
		if (p.vandal && marks.length > 0) {
			who("vandal", "Who ruined this poster?", p.vandal, { poster, target: p.target }, p.by);
		}
	}
	who(
		"thief",
		"Who stole the most packages with something nasty inside?",
		only(tally(of(facts, "theft").flatMap((t) => (t.good ? [] : [t.by])))),
	);
	who("iced", "Who got iced the most?", only(tally(of(facts, "iced").map((m) => m.by))));
	who("flush", "Who flushed first?", of(facts, "firstFlush")[0]?.by ?? null);
	doors((closer) => `Who did ${closer} close the door on?`);
	wins(set.games);
	return done();
}

function awards(facts: MatchFacts): Array<Award> {
	const out: Array<Award> = [];
	const okay = allowed(facts);

	const note = best(of(facts, "line").filter(okay), (l) => l.votes);
	if (note) {
		out.push({ title: "Best Note", who: note.by, text: note.text, amount: note.votes });
	}

	const [cat] = of(facts, "pet")
		.filter((p) => okay(p) && p.drawing.length > 0)
		.sort((a, b) => a.right - b.right);
	if (cat) {
		out.push({
			title: "Worst Cat",
			who: cat.by,
			poster: [...cat.drawing, ...visibleMarks(facts, cat)],
			amount: cat.right,
		});
	}

	out.push(...biggestBetrayal(facts, set.promiseLines));

	const cold = best(of(facts, "iced").filter(okay), (m) => m.lost);
	if (cold) {
		out.push({ title: "Coldest Shower", who: cold.by, amount: cold.lost });
	}

	const pirates = tally(of(facts, "theft").flatMap((t) => (t.good && okay(t) ? [t.by] : [])));
	const pirate = best([...pirates], ([, n]) => n);
	if (pirate) {
		out.push({ title: "Porch Pirate", who: pirate[0], amount: pirate[1] });
	}

	out.push(...longestHunt(facts));
	return out;
}

const set: GameSet = {
	id: content.set,
	name: "NYC apartment",
	games: [
		{
			id: "notes",
			name: "Per My Last Note",
			rule: "Leave a petty note, then answer someone else’s.",
			minPeople: settings.notes.minPeople,
			module: notes,
		},
		{
			id: "shower",
			name: "No Hot Water",
			rule: "Hold to shower. Let go before it turns cold.",
			module: shower,
		},
		{
			id: "packages",
			name: "Not My Package",
			rule: "Label your package. Steal someone else’s.",
			module: packages,
		},
		{
			id: "pets",
			name: "Lost Cat",
			rule: "Draw your cat from memory while a neighbor ruins it.",
			module: pets,
		},
	],
	words: {
		level: "floor",
		levels: "floors",
		trust: "The elevator",
		hold: "Hold the door",
		close: "Close the door",
		held: "held the door",
		closed: "closed the door",
		alone: "You take the stairs.",
		standIn: "doorman",
		final: "Roof Rush",
		goal: "the roof",
		winner: "super",
	},
	coverable: ["note", "reply", "building", "label", "poster", "marks"],
	promiseLines: content.elevator_lines.map((text) => ({ text, promise: promises.has(text) })),
	doormanLines: content.doorman_lines,
	botNames: content.bot.names,
	houseRules: content.house_rules.map((text, i) => ({ id: houseRules[i], text })),
	questions,
	awards,
};

export default set;
