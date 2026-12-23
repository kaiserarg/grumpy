import type {
	Award,
	Env,
	GameSet,
	Id,
	MatchFacts,
	Moment,
	Question,
	QuestionOption,
} from "../../game/types.ts";
import { settings } from "../../game/settings.ts";
import { shuffle } from "../../game/util.ts";
import content from "./content.json" with { type: "json" };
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

type Of<K extends Moment["kind"]> = Extract<Moment, { kind: K }>;
const of = <K extends Moment["kind"]>(facts: MatchFacts, kind: K): Array<Of<K>> =>
	facts.moments.filter((m): m is Of<K> => m.kind === kind);

/** The one person with the most, or null when it's a tie or nobody has any. */
function only(counts: Map<Id, number>): Id | null {
	const top = Math.max(0, ...counts.values());
	const best = [...counts].filter(([, n]) => n === top && n > 0);
	return best.length === 1 ? best[0][0] : null;
}
function tally(ids: Array<Id>): Map<Id, number> {
	const out = new Map<Id, number>();
	for (const id of ids) {
		out.set(id, (out.get(id) ?? 0) + 1);
	}
	return out;
}
/** The fake marks, unless the room covered them. */
const visibleMarks = (facts: MatchFacts, p: Of<"pet">) =>
	facts.covered(p.target.replace("poster", "marks")) ? [] : p.marks;
const plain = (text: string): string => text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");

function questions(facts: MatchFacts, env: Env): Array<Question> {
	const out: Array<Question> = [];
	const people = facts.players.filter((id) => !facts.isDoorman(id));
	const name = facts.name;
	const usable = (id: Id | null): id is Id => id !== null && people.includes(id);

	const who = (
		kind: string,
		text: string,
		about: Id | null,
		extra: Partial<Question> = {},
		not?: Id,
	) => {
		if (!usable(about)) {
			return;
		}
		const options = people.filter((id) => id !== not);
		if (options.length < 2) {
			return;
		}
		out.push({
			kind,
			text,
			about,
			options: options.map((player) => ({ player })),
			answer: options.indexOf(about),
			...extra,
		});
	};
	const list = (
		kind: string,
		text: string,
		about: Id,
		options: Array<QuestionOption>,
		isRight: (o: QuestionOption) => boolean,
		extra: Partial<Question> = {},
	) => {
		if (!usable(about)) {
			return;
		}
		const mixed = shuffle(env, options);
		out.push({ kind, text, about, options: mixed, answer: mixed.findIndex(isRight), ...extra });
	};

	/** Lines that two people wrote the same way have two right answers. */
	const unique = <T extends { text: string; by: Id }>(all: Array<T>): Array<T> =>
		all.filter(
			(l) =>
				plain(l.text) !== "" && !all.some((o) => o.by !== l.by && plain(o.text) === plain(l.text)),
		);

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
	for (const id of people) {
		// Only when they betrayed exactly one person, and that person is still here.
		const shut = facts.rides.flatMap((r) => {
			const other = r.a === id ? r.b : r.b === id ? r.a : null;
			return other && r.choices[id] === "close" ? [other] : [];
		});
		const victims = new Set(shut);
		const [victim] = victims;
		if (victims.size !== 1 || !usable(victim ?? null)) {
			continue;
		}
		const options = people.filter((p) => p !== id);
		list(
			"door",
			`Who did ${name(id)} close the door on?`,
			id,
			options.map((player) => ({ player })),
			(o) => "player" in o && o.player === victim,
		);
	}
	const wins = of(facts, "won");
	for (const g of set.games) {
		const winners = wins.filter((w) => w.game === g.id);
		if (winners.length === 1) {
			who("won", `Who won ${g.name}?`, winners[0].by);
		}
	}
	return out.filter((q) => q.answer >= 0 && !(q.target && facts.covered(q.target)));
}

function awards(facts: MatchFacts): Array<Award> {
	const out: Array<Award> = [];
	const best = <T>(items: Array<T>, score: (item: T) => number): T | undefined =>
		items.filter((i) => score(i) > 0).sort((a, b) => score(b) - score(a))[0];
	const okay = (m: { by: Id; target?: string }) =>
		!facts.isDoorman(m.by) && !(m.target && facts.covered(m.target));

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

	const betrayal = best(
		facts.rides.flatMap((r) =>
			[r.a, r.b].flatMap((id) => {
				if (!id || facts.isDoorman(id) || r.choices[id] !== "close") {
					return [];
				}
				const line = r.lines[id];
				const said = line === undefined ? undefined : set.promiseLines[line];
				return said?.promise ? [{ by: id, text: said.text, stake: r.stake }] : [];
			}),
		),
		(b) => b.stake,
	);
	if (betrayal) {
		out.push({ title: "Biggest Betrayal", who: betrayal.by, text: betrayal.text });
	}

	const cold = best(of(facts, "iced").filter(okay), (m) => m.lost);
	if (cold) {
		out.push({ title: "Coldest Shower", who: cold.by, amount: cold.lost });
	}

	const pirates = tally(of(facts, "theft").flatMap((t) => (t.good && okay(t) ? [t.by] : [])));
	const pirate = best([...pirates], ([, n]) => n);
	if (pirate) {
		out.push({ title: "Porch Pirate", who: pirate[0], amount: pirate[1] });
	}

	const hunts = new Map<Id, number>();
	for (const h of of(facts, "hunt")) {
		if (okay(h)) {
			hunts.set(h.by, (hunts.get(h.by) ?? 0) + h.levels);
		}
	}
	const hunter = best([...hunts], ([, n]) => n);
	if (hunter) {
		out.push({ title: "Longest Hunt", who: hunter[0], amount: hunter[1] });
	}
	return out;
}

const set: GameSet = {
	id: content.set,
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
	words: { level: "floor", trust: "elevator", goal: "roof", bottom: "basement" },
	promiseLines: content.elevator_lines.map((text) => ({ text, promise: promises.has(text) })),
	doormanLines: content.doorman_lines,
	botNames: content.bot.names,
	houseRules: content.house_rules.map((text, i) => ({ id: houseRules[i], text })),
	questions,
	awards,
};

export default set;
