import { settings } from "../../game/settings.ts";
import type { Award, Env, GameSet, Id, MatchFacts, Question } from "../../game/types.ts";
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
import content from "./content.json" with { type: "json" };
import { interrupt } from "./interrupt.ts";
import { maps } from "./maps.ts";
import { seats } from "./seats.ts";
import { trains } from "./trains.ts";

function questions(facts: MatchFacts, env: Env): Array<Question> {
	const { who, list, doors, wins, done } = asker(facts, env);
	const { name } = facts;

	for (const p of unique(of(facts, "pitch"))) {
		if (p.coins > 0) {
			who("pitch", `Who sold this? “${p.text}”`, p.by, { target: p.target });
		}
	}
	for (const t of unique(of(facts, "thing"))) {
		who("thing", `Who packed “${t.text}”?`, t.by, { target: t.target });
	}
	for (const c of of(facts, "clearance")) {
		list(
			"clearance",
			"What was everyone selling in the clearance sale?",
			c.by,
			[c.text, ...c.others].map((text) => ({ text })),
			(o) => "text" in o && o.text === c.text,
			{ target: c.target },
		);
	}
	const most = (kind: "sat" | "slept" | "stood") => only(tally(of(facts, kind).map((m) => m.by)));
	who("slept", "Who pretended to sleep in front of grandma the most?", most("slept"));
	who("stood", "Who gave up their seat the most?", most("stood"));
	who("sat", "Who sat down the most?", most("sat"));
	for (const t of of(facts, "trip")) {
		list(
			"trip",
			`Where was ${name(t.by)} really going on the last ride?`,
			t.by,
			t.places.map((text) => ({ text })),
			(o) => "text" in o && o.text === t.places[t.side],
		);
		list(
			"bag",
			`What did ${name(t.by)} have in their bag on the last ride?`,
			t.by,
			[t.thing, ...t.others].map((text) => ({ text })),
			(o) => "text" in o && o.text === t.thing,
		);
	}
	for (const e of unique(of(facts, "excuse"))) {
		who("excuse", `Whose excuse was this? “${e.text}”`, e.by, { target: e.target });
	}
	for (const m of of(facts, "map")) {
		const map = m.lines;
		list(
			"map",
			`What was ${name(m.by)}’s map really called?`,
			m.by,
			m.titles.map((text) => ({ text })),
			(o) => "text" in o && o.text === m.titles[m.real],
			{ map, target: m.target },
		);
		for (const f of m.fakes) {
			if (f.picks > 0 && !facts.covered(m.target)) {
				const text = `Who called ${name(m.by)}’s map “${f.text}”?`;
				who("fake", text, f.by, { map, target: f.target }, m.by);
			}
		}
	}
	doors((closer) => `Who did ${closer} let the doors close on?`);
	wins(set.games);
	return done();
}

function awards(facts: MatchFacts): Array<Award> {
	const out: Array<Award> = [];
	const okay = allowed(facts);

	const pitch = best(of(facts, "pitch").filter(okay), (p) => p.coins);
	if (pitch) {
		out.push({
			title: "Salesperson of the Year",
			who: pitch.by,
			text: pitch.text,
			amount: pitch.coins,
		});
	}
	const [lost] = of(facts, "map")
		.filter((m) => okay(m) && m.lines.length > 0)
		.sort((a, b) => a.right - b.right);
	if (lost) {
		out.push({
			title: "Most Lost Map",
			who: lost.by,
			text: lost.titles[lost.real],
			map: lost.lines,
			amount: lost.right,
		});
	}
	out.push(...biggestBetrayal(facts, set.promiseLines));

	const most = (counts: Map<Id, number>) => best([...counts], ([, n]) => n);
	const sleeper = most(tally(of(facts, "slept").flatMap((m) => (okay(m) ? [m.by] : []))));
	if (sleeper) {
		out.push({ title: "Heaviest Sleeper", who: sleeper[0], amount: sleeper[1] });
	}
	const guide = best(of(facts, "tricked").filter(okay), (m) => m.count);
	if (guide) {
		out.push({ title: "Worst Directions", who: guide.by, amount: guide.count });
	}
	out.push(...longestHunt(facts));
	return out;
}

const words = content.place_words;
const rule = (id: string): string => content.game_intros.find((g) => g.game === id)?.line ?? "";

const set: GameSet = {
	id: content.set,
	name: words.set_name,
	games: [
		{
			id: interrupt.id,
			name: "Sorry to Interrupt",
			rule: rule(interrupt.id),
			minPeople: settings.interrupt.minPeople,
			module: interrupt,
		},
		{
			id: seats.id,
			name: "Someone’s Sitting There",
			rule: rule(seats.id),
			module: seats,
		},
		{ id: trains.id, name: "Wrong Train", rule: rule(trains.id), module: trains },
		{ id: maps.id, name: "Not to Scale", rule: rule(maps.id), module: maps },
	],
	words: {
		level: words.level,
		levels: words.levels,
		trust: "The doors",
		hold: words.hold,
		close: words.close,
		held: "held the doors",
		closed: words.close_past,
		alone: words.alone,
		standIn: words.stand_in.replace("The ", ""),
		final: words.final,
		goal: "the last train",
		winner: "conductor",
	},
	announcements: content.announcements,
	coverable: ["thing", "pitch", "excuse", "map", "title"],
	promiseLines: content.door_lines.map((text) => ({
		text,
		promise: content.door_promises.includes(text),
	})),
	doormanLines: content.conductor_lines,
	botNames: content.bot.names,
	houseRules: content.house_rules,
	questions,
	awards,
};

export default set;
