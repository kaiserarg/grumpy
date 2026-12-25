#!/usr/bin/env node
// Replays real histories and asks what each value is now. What it measures, and what it doesn't: docs/bench.md.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Git } from "../src/git.ts";
import { type Change, type Replay, replay, type Subject } from "./history.ts";
import {
	type Answer,
	baselines,
	claimOf,
	committed,
	crosstie,
	type Note,
	pieces,
	type Store,
} from "./stores.ts";

export const SITUATIONS = [
	"At the tip",
	"On an older commit",
	"On a side branch",
	"After a revert nobody noted",
	"After a change nobody noted",
	"Taken out of the code",
] as const;
const HERE = SITUATIONS.slice(0, -1);
export type Situation = (typeof SITUATIONS)[number];
export const RESULTS = ["right", "wrong", "doubtRight", "doubtWrong", "silent"] as const;
export type Result = (typeof RESULTS)[number];
export type Question = { subject: Subject; commit: string; truth: string | null; situation: Situation };
export type Score = Record<Result, number> & { asked: number; alsoWrong: number; tokens: number; ms: number };

/** The same choice on every run with the same seed, without favouring anything. */
const dice = (...parts: string[]) =>
	createHash("sha256").update(parts.filter(Boolean).join(" ")).digest().readUInt32BE(0) / 2 ** 32;
const some = <T>(list: T[], most: number, seed: string, key: (item: T) => string) =>
	[...list].sort((a, b) => dice(seed, key(a)) - dice(seed, key(b))).slice(0, most);

export const judge = (
	{ subject, truth }: Question,
	{ served }: Answer,
): { result: Result; alsoWrong: boolean } => {
	const about = served.filter(({ note }) => note.subject.id === subject.id);
	const first = about[0];
	const right = first?.note.value === truth;
	return {
		result: !first
			? "silent"
			: first.sure
				? right
					? "right"
					: "wrong"
				: right
					? "doubtRight"
					: "doubtWrong",
		alsoWrong: about.some(({ note, sure }) => sure && note.value !== truth),
	};
};

/** What a writer notes who looks at each commit, but misses one change in four and never notes a revert. */
export function write(changes: Change[], order: Map<string, number>, misses = 0.25, seed = "") {
	const noted = new Set<Change>();
	for (const change of changes) {
		const missed = !change.first && dice(seed, "note", change.commit, change.subject.id) < misses;
		if (change.value !== null && !change.revert && !missed) noted.add(change);
	}
	const notes: Note[] = [...noted]
		.sort((a, b) => order.get(a.commit)! - order.get(b.commit)!)
		.map((change, i) => ({
			subject: change.subject,
			value: change.value!,
			commit: change.commit,
			// Written in this order, whatever the clocks of the committers said.
			on: new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString(),
			text: claimOf(change.subject, change.value!),
		}));
	return { notes, noted };
}

export async function questions(
	history: Replay,
	noted: Set<Change>,
	subjects: Subject[],
	ancestors: (commit: string) => Set<string>,
	tip: string,
	{ older = 6, side = 6, each = 25, seed = "" } = {},
): Promise<Question[]> {
	const main = new Set<string>();
	const bySha = new Map(history.commits.map((commit) => [commit.sha, commit]));
	for (let at = bySha.get(tip); at; at = bySha.get(at.parents[0] ?? "")) main.add(at.sha);
	const ids = new Set(subjects.map(({ id }) => id));
	const mine = history.changes.filter(({ subject }) => ids.has(subject.id));
	const order = new Map(history.commits.map(({ sha }, i) => [sha, i]));

	const line = history.commits.filter(({ sha }) => main.has(sha) && sha !== tip);
	const places: [string, Situation][] = [[tip, "At the tip"]];
	for (let i = 1; i <= older; i++) {
		const commit = line[Math.floor((line.length * i) / (older + 1))];
		if (commit) places.push([commit.sha, "On an older commit"]);
	}
	const changing = new Set(mine.filter(({ commit }) => !main.has(commit)).map(({ commit }) => commit));
	for (const sha of some([...changing], side, seed, (item) => item)) places.push([sha, "On a side branch"]);
	const reverts = new Set(mine.filter(({ revert }) => revert).map(({ commit }) => commit));
	for (const sha of some([...reverts], side, seed, (item) => item))
		places.push([sha, "After a revert nobody noted"]);

	const out: Question[] = [];
	for (const [commit, place] of places) {
		const now = await history.at(commit);
		const names = new Set([...now.keys()].map((id) => id.slice(id.indexOf("#"))));
		const here = ancestors(commit);
		const last = new Map<string, Change>();
		for (const change of mine)
			if (here.has(change.commit)) {
				const old = last.get(change.subject.id);
				if (!old || order.get(old.commit)! <= order.get(change.commit)!) last.set(change.subject.id, change);
			}
		const askable = subjects.filter(({ id, name, kind }) => {
			const change = last.get(id);
			if (!change) return false;
			if (now.has(id)) return true;
			// Gone, and not only moved to another file.
			return kind !== "function" && change.value === null && !names.has(`#${name}`);
		});
		const first =
			place === "After a revert nobody noted" ? (id: string) => last.get(id)!.commit === commit : () => true;
		const fitting = askable.filter(({ id }) => first(id));
		const pick = (list: Subject[], most: number) => some(list, most, seed, ({ id }) => `${commit} ${id}`);
		// Most values that ever were are gone. Asked about in that proportion, they would be all this measures.
		const asked = [
			...pick(
				fitting.filter(({ id }) => now.has(id)),
				each,
			),
			...pick(
				fitting.filter(({ id }) => !now.has(id)),
				each / 5,
			),
		];
		for (const subject of asked) {
			const change = last.get(subject.id)!;
			const truth = now.get(subject.id) ?? null;
			const situation: Situation =
				truth === null
					? "Taken out of the code"
					: change.revert
						? "After a revert nobody noted"
						: !noted.has(change)
							? "After a change nobody noted"
							: place;
			out.push({ subject, commit, truth, situation });
		}
	}
	return out;
}

export type Report = {
	repo: string;
	commit: string;
	commits: number;
	subjects: number;
	notes: number;
	questions: number;
	untied: number;
	seconds: number;
	scores: Map<string, Map<Situation, Score>>;
};

/** `path` is a clone that may be written to: Crosstie keeps its log in it. */
export async function bench(path: string, repo: string, tip = "HEAD", seed = "", most = 40): Promise<Report> {
	const start = performance.now();
	const git = await Git.open(path);
	const second = `${path}-noslot`;
	execFileSync("git", ["clone", "-q", "--local", "--no-checkout", path, second]);
	const other = await Git.open(second);
	try {
		const commit = (await git.info(`${tip}^{commit}`))!.oid;
		const history = await replay(git, commit);
		const parents = new Map(history.commits.map((item) => [item.sha, item.parents]));
		const known = new Map<string, Set<string>>();
		const ancestors = (sha: string) => {
			let found = known.get(sha);
			if (!found) {
				found = new Set([sha]);
				for (const at of found) for (const parent of parents.get(at) ?? []) found.add(parent);
				known.set(sha, found);
			}
			return found;
		};
		const times = new Map<string, { subject: Subject; times: number }>();
		for (const { subject } of history.changes)
			times.set(subject.id, { subject, times: (times.get(subject.id)?.times ?? 0) + 1 });
		const changed = [...times.values()].filter((item) => item.times > 1).map(({ subject }) => subject);
		const kinds = [...new Set(changed.map(({ kind }) => kind))];
		const subjects = kinds.flatMap((kind) =>
			some(
				changed.filter((subject) => subject.kind === kind),
				most,
				seed,
				({ id }) => id,
			),
		);
		const ids = new Set(subjects.map(({ id }) => id));
		const order = new Map(history.commits.map(({ sha }, i) => [sha, i]));
		const { notes, noted } = write(
			history.changes.filter(({ subject }) => ids.has(subject.id)),
			order,
			0.25,
			seed,
		);
		const asked = await questions(history, noted, subjects, ancestors, commit, { seed });
		const { events, untied } = await pieces(git, notes);
		const withSlots = await crosstie(git, notes, events, true);
		const without = await crosstie(other, notes, events, false);
		const stores: Store[] = [...baselines(notes, committed(history.commits, ancestors)), without, withSlots];
		const scores: Report["scores"] = new Map();
		for (const store of stores) {
			const mine = new Map<Situation, Score>();
			scores.set(store.name, mine);
			for (const question of asked) {
				const began = performance.now();
				const answer = await store.ask(question.subject, question.commit);
				const ms = performance.now() - began;
				const { result, alsoWrong } = judge(question, answer);
				const score = mine.get(question.situation) ?? empty();
				score.asked++;
				score[result]++;
				score.alsoWrong += Number(alsoWrong);
				score.tokens += answer.tokens;
				score.ms += ms;
				mine.set(question.situation, score);
			}
		}
		withSlots.close();
		without.close();
		return {
			repo,
			commit,
			commits: history.commits.length,
			subjects: subjects.length,
			notes: notes.length,
			questions: asked.length,
			untied,
			seconds: (performance.now() - start) / 1000,
			scores,
		};
	} finally {
		git.close();
		other.close();
	}
}
const empty = (): Score => ({
	...{ right: 0, wrong: 0, doubtRight: 0, doubtWrong: 0, silent: 0 },
	...{ asked: 0, alsoWrong: 0, tokens: 0, ms: 0 },
});
const plus = (a: Score, b: Score): Score =>
	Object.fromEntries(Object.entries(a).map(([key, value]) => [key, value + b[key as keyof Score]])) as Score;

const HEAD =
	"| | Right | **Wrong, as if true** | Doubted, was wrong | Doubted, was right | Silent | A wrong one beside it | Tokens |\n| --- | --: | --: | --: | --: | --: | --: | --: |";
const percent = (part: number, all: number) => (all ? `${part} (${Math.round((100 * part) / all)}%)` : "0");
const row = (name: string, s: Score) =>
	`| ${name} | ${percent(s.right, s.asked)} | ${percent(s.wrong, s.asked)} | ${percent(s.doubtWrong, s.asked)} | ${percent(s.doubtRight, s.asked)} | ${percent(s.silent, s.asked)} | ${percent(s.alsoWrong, s.asked)} | ${Math.round(s.tokens / s.asked)} |`;

export function markdown(reports: Report[]): string {
	const lines = [
		"| Repository | Commit | Commits | Values followed | Notes | Questions | Seconds |",
		"| --- | --- | --: | --: | --: | --: | --: |",
		...reports.map(
			(r) =>
				`| ${r.repo} | \`${r.commit.slice(0, 10)}\` | ${r.commits} | ${r.subjects} | ${r.notes} | ${r.questions} | ${r.seconds.toFixed(0)} |`,
		),
	];
	const names = [...reports[0]!.scores.keys()];
	const total = (name: string, only: Report[], situations: readonly Situation[]) =>
		only
			.flatMap((r) => situations.map((situation) => r.scores.get(name)!.get(situation) ?? empty()))
			.reduce(plus, empty());
	const table = (title: string, only: Report[], situations: readonly Situation[]) => {
		const asked = total(names[0]!, only, situations).asked;
		if (!asked) return;
		lines.push("", `### ${title} (${asked} questions)`, "", HEAD);
		for (const name of names) lines.push(row(name, total(name, only, situations)));
	};
	table("All values that are in the code", reports, HERE);
	for (const situation of SITUATIONS) table(situation, reports, [situation]);
	for (const report of reports) table(`${report.repo}, values that are in the code`, [report], HERE);
	lines.push("", "| | Milliseconds per question |", "| --- | --: |");
	for (const name of names) {
		const all = total(name, reports, SITUATIONS);
		lines.push(`| ${name} | ${(all.ms / all.asked).toFixed(1)} |`);
	}
	return lines.join("\n");
}

const PINNED = [
	{ url: "https://github.com/fastify/fastify", commit: "683453c4734ec0e15e11de66d1ce659a232a9776" },
	{ url: "https://github.com/pallets/flask", commit: "49943b5a94413a530761350f04e896f76e8d620e" },
	{ url: "https://github.com/honojs/hono", commit: "4e045df87f25992af6ec0be559f1e372ca10a382" },
	{ url: "https://github.com/pallets/click", commit: "433aba86a63681012bf7173a8881d3aca0ecc9e8" },
];

async function main(args: string[]) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: { seed: { type: "string", default: "" } },
	});
	const [path, commit] = positionals;
	// A public repository is fetched once. Every run then works on a new copy.
	const kept = join(tmpdir(), "crosstie-bench");
	mkdirSync(kept, { recursive: true });
	const work = mkdtempSync(join(tmpdir(), "crosstie-bench-run-"));
	// Not among the projects of whoever runs this.
	process.env.CROSSTIE_HOME = join(work, "home");
	const git = (...args: string[]) => execFileSync("git", args, { stdio: ["ignore", "pipe", "inherit"] });
	const reports: Report[] = [];
	try {
		const list = path ? [{ url: resolve(path), commit: commit ?? "HEAD" }] : PINNED;
		for (const { url, commit } of list) {
			const name = basename(url);
			let from = url;
			if (/^https:/.test(url)) {
				from = join(kept, `${name}.git`);
				if (!existsSync(from)) git("clone", "-q", "--bare", url, from);
			}
			const copy = join(work, name);
			git("clone", "-q", "--no-checkout", from, copy);
			console.error(`${name}…`);
			reports.push(await bench(copy, /^https:/.test(url) ? url.slice(8) : name, commit, values.seed));
		}
		console.log(markdown(reports));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
if (import.meta.main ?? process.argv[1] === import.meta.filename) await main(process.argv.slice(2));
