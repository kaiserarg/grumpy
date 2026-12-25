import { DatabaseSync } from "node:sqlite";
import type { NewEvent } from "../src/events.ts";
import type { Git } from "../src/git.ts";
import { open } from "../src/index.ts";
import { Ledger } from "../src/ledger.ts";
import { tokensIn } from "../src/text.ts";
import { openTies, TieError } from "../src/ties.ts";
import type { Tie } from "../src/types.ts";
import type { Commit, Subject } from "./history.ts";

export type Note = { subject: Subject; value: string; commit: string; on: string; text: string };
/** What a store answers. `sure`: it is served as true, and not as something to check first. */
export type Answer = { served: { note: Note; sure: boolean }[]; tokens: number };
export type Store = { name: string; ask(subject: Subject, commit: string): Promise<Answer> };

export const question = ({ kind, name, path }: Subject) =>
	kind === "function" ? `What is the function ${name} in ${path} called now?` : `What is ${name} in ${path}?`;
export const claimOf = ({ kind, name, path }: Subject, value: string) =>
	kind === "function"
		? `The function known as ${name} in ${path} is called ${value}`
		: `${name} in ${path} is ${value}`;

const FEW = 5;
const wordsOf = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];

/** Notes in one file, found by BM25. What differs between the baselines is which notes there are, and their order. */
export class Notes {
	#db = new DatabaseSync(":memory:");
	#notes: Note[];
	constructor(notes: Note[]) {
		this.#notes = notes;
		this.#db.exec("CREATE VIRTUAL TABLE note USING fts5(text, tokenize = 'porter unicode61')");
		const insert = this.#db.prepare("INSERT INTO note (rowid, text) VALUES (?, ?)");
		for (const [i, note] of notes.entries()) insert.run(i + 1, note.text);
	}
	/** Best first. Equal ones in the order of the file. */
	find(subject: Subject, keep: (note: Note) => boolean = () => true): { note: Note; score: number }[] {
		const query = wordsOf(question(subject)).map((word) => `"${word}"`);
		const rows = this.#db
			.prepare("SELECT rowid, -bm25(note) AS score FROM note WHERE note MATCH ? ORDER BY score DESC, rowid")
			.iterate(query.join(" OR "));
		const found: { note: Note; score: number }[] = [];
		for (const row of rows as Iterable<{ rowid: number; score: number }>) {
			const note = this.#notes[row.rowid - 1]!;
			if (keep(note)) found.push({ note, score: row.score });
			if (found.length === 200) break;
		}
		return found;
	}
}
const answer = (notes: Note[]): Answer => ({
	served: notes.map((note) => ({ note, sure: true })),
	tokens: tokensIn(notes.map(({ text }) => `- ${text}\n`).join("")),
});
/** Those that match about as well as the best one, the newest first. */
const newestFirst = (found: { note: Note; score: number }[]) =>
	found
		.filter(({ score }) => score >= found[0]!.score * 0.9)
		.map(({ note }) => note)
		.sort((a, b) => (a.on < b.on ? 1 : -1))
		.slice(0, FEW);

export function baselines(notes: Note[], visible: (note: Note, commit: string) => boolean): Store[] {
	const all = new Notes(notes);
	const last = new Map<string, Note>();
	for (const note of notes) last.set(note.subject.id, note);
	const slots = new Notes([...last.values()]);
	return [
		{
			name: "Notes, best match",
			ask: async (subject) =>
				answer(
					all
						.find(subject)
						.slice(0, FEW)
						.map(({ note }) => note),
				),
		},
		{ name: "Notes, newest first", ask: async (subject) => answer(newestFirst(all.find(subject))) },
		{
			name: "Slots, last value wins",
			ask: async (subject) =>
				answer(
					slots
						.find(subject)
						.slice(0, FEW)
						.map(({ note }) => note),
				),
		},
		{
			name: "Notes committed with the code, newest first",
			ask: async (subject, commit) => answer(newestFirst(all.find(subject, (note) => visible(note, commit)))),
		},
	];
}

/** Which notes a notes file has on a commit, when it is in the repository: it is branched, merged and reverted too. */
export function committed(commits: Commit[], ancestors: (commit: string) => Set<string>) {
	const gone = new Map<string, Set<string>>();
	return (note: Note, commit: string) => {
		const here = ancestors(commit);
		let taken = gone.get(commit);
		if (!taken) {
			taken = new Set();
			const did = new Map(commits.map((item) => [item.sha, item.reverts]));
			for (const { sha, reverts } of commits) {
				if (!here.has(sha)) continue;
				for (const old of reverts) {
					taken.add(old);
					// A revert of a revert brings the first one back.
					for (const back of did.get(old) ?? []) taken.delete(back);
				}
			}
			gone.set(commit, taken);
		}
		return here.has(note.commit) && !taken.has(note.commit);
	};
}

/** The pieces an agent would write for these notes, each tied to the code it is about, on its commit. */
export async function pieces(git: Git, notes: Note[]): Promise<{ events: NewEvent[]; untied: number }> {
	const ties = openTies(git);
	const events: NewEvent[] = [];
	let untied = 0;
	for (const { subject, value, commit, text, on } of notes) {
		const symbol = subject.kind === "function" ? value : subject.name;
		let tie: Tie;
		try {
			tie = await ties.tie({ path: subject.path, symbol }, commit, text);
		} catch (error) {
			if (!(error instanceof TieError)) throw error;
			// An agent that can't tie to the symbol ties to the file.
			untied++;
			tie = await ties.tie(subject.path, commit, text);
		}
		events.push({
			...{ t: "piece", kind: "fact", claim: text, slot: slotOf(subject), value, ties: [tie], from: [] },
			...{ at: commit, on, by: { agent: "bench", trust: "agent" } },
		});
	}
	ties.close();
	return { events, untied };
}

/** Crosstie itself, on the repository, through its log and recall. */
export async function crosstie(
	git: Git,
	notes: Note[],
	events: NewEvent[],
	slots: boolean,
): Promise<Store & { close(): void }> {
	const log = await Ledger.open(git);
	const written = (await log.append(
		slots
			? events
			: events.map((event) => {
					const { slot: _slot, value: _value, ...rest } = event as Extract<NewEvent, { t: "piece" }>;
					return rest;
				}),
	))!;
	log.close();
	const byId = new Map(written.map(({ id }, i) => [id, notes[i]!]));
	const memory = await open(git.root);
	return {
		name: slots ? "Crosstie" : "Crosstie, writer names no slot",
		async ask(subject, commit) {
			const found = await memory.recall({
				query: question(subject),
				files: [subject.path],
				at: commit,
				budget: 300,
			});
			const served = found.pieces
				.map(({ piece, state, score }) => ({ note: byId.get(piece.id)!, sure: state === "holds", score }))
				// An agent takes what holds over what may not.
				.sort((a, b) => Number(b.sure) - Number(a.sure) || b.score - a.score);
			return { served, tokens: found.tokens };
		},
		close: () => memory.close(),
	};
}
const slotOf = ({ path, name }: Subject) =>
	`${path}.${name}`
		.replace(/[^\w$@/.-]/g, "-")
		.replace(/\.{2,}/g, ".")
		.replace(/^\.|\.$/g, "");
