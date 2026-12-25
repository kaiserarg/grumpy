// The memory of one project, wherever its log is kept. ./index.ts opens the one on this machine, ../host one on a server.
// So nothing here may need files, git or a process of its own, only what it is given.

import { answer, type Known } from "./ask.ts";
import type { Code } from "./code.ts";
import { decide, type Facts } from "./decide.ts";
import type { NewEvent } from "./events.ts";
import type { Log, Repo, Settles } from "./log.ts";
import type { Looks } from "./looks.ts";
import { cited, listed, MOST, opened, pageId, pagesIn } from "./pages.ts";
import {
	type Asked,
	applies,
	changesFor,
	choose,
	type Search,
	short,
	type Touched,
	tell,
	trusts,
} from "./recall.ts";
import { clashes, oneLine, problem, repeats, said } from "./text.ts";
import type {
	Answer,
	By,
	Crosstie,
	Decided,
	DecideInput,
	Event,
	Exec,
	Id,
	ListedPage,
	Page,
	PageInput,
	Picture,
	Piece,
	Remembered,
	RememberInput,
	Standing,
	State,
	Tie,
} from "./types.ts";
import {
	around,
	changePairs,
	commitNode,
	fileNode,
	type Pair,
	type Ranker,
	ranker,
	taskNode,
	weave,
} from "./web.ts";

const PROOF_TIME = 120_000;
const PROOF_OUTPUT = 4000;
/** The last moment that a year of four digits can say. */
const LAST = Date.parse("9999-12-31T23:59:59.999Z");

/** What a coding agent may do to a decision is read it, build on it, and ask about it. */
const ONLY_PRODUCT =
	"That is for whoever decides about the product. If it can't stay as it is, raise a question about it: that shows up next to it until it is answered.";

export type Parts = {
	log: Log;
	search: Search;
	/** The repository it is asked from. */
	here?: Code | null;
	/** Opens another repository of the project, if it can be reached. */
	find?: (id: string, path: string) => Promise<Code | null>;
	/** What each run has seen. Without it, since() works that out from the log. */
	looks?: Looks | null;
};

export class Memory implements Crosstie {
	readonly #here: Code | null;
	/** The project's other repositories, opened when something is known about them. Null: not on this machine. */
	readonly #others = new Map<string, Promise<Code | null>>();
	readonly #find: Parts["find"];
	readonly #log: Log;
	readonly #search: Search;
	readonly #looks: Looks | null;
	#searched: readonly Event[] | null = null;
	#pairs: { head: string; pairs: Pair[] } | null = null;
	#ranker: { key: string; ranker: Ranker } | null = null;
	#then: { at: string; events: readonly Event[]; standings: Standing[]; until: number } | null = null;
	#last = 0;
	#queue: Promise<unknown> = Promise.resolve();

	constructor({ log, search, here = null, find, looks = null }: Parts) {
		this.#log = log;
		this.#search = search;
		this.#here = here;
		this.#find = find;
		this.#looks = looks;
	}

	get project() {
		return this.#log.project;
	}
	get notice() {
		return this.#log.notice;
	}

	/** The repository that something was written in. */
	#code(repo: string | undefined): Promise<Code | null> {
		if (repo === undefined || repo === this.#here?.id) return Promise.resolve(this.#here);
		let known = this.#others.get(repo);
		if (!known) {
			const path = this.#log.repos().find(({ id }) => id === repo)?.path;
			known = this.#find?.(repo, path ?? "") ?? Promise.resolve(null);
			this.#others.set(repo, known);
		}
		return known;
	}
	/** Which code is meant when a piece is changed. */
	async #codeOf(piece: Piece): Promise<Code | null> {
		const code = piece.scope ? null : await this.#code(piece.repo);
		if (!code && piece.ties.length)
			throw new Error(`[${short(piece.id)}] is about code in a repository that isn't on this machine.`);
		return code;
	}
	/** Where an event about a piece is written: the piece's repository and its commit, or nowhere for the project. */
	async #spot(piece: Piece): Promise<{ at: string; repo?: string }> {
		const code = await this.#codeOf(piece);
		return code
			? { at: await code.head(), repo: code.id }
			: { at: "", ...(piece.repo && { repo: piece.repo }) };
	}

	/** One at a time: two agents of one process that learn the same thing at once must not both write it. */
	#alone<T>(work: () => Promise<T>): Promise<T> {
		const done = this.#queue.then(work, work);
		this.#queue = done.catch(() => {});
		return done;
	}

	/** A time later than anything this process wrote, so what it wrote stays in order. */
	#now(): string {
		this.#last = Math.max(Date.now(), this.#last + 1);
		return new Date(this.#last).toISOString();
	}
	/**
	 * The time for an event about some pieces. Whoever writes it knows what was said about them and what they
	 * rest on, so it is later than all of that, also when another machine's clock runs ahead.
	 */
	async #after(ids: Iterable<Id>, slot?: string): Promise<string> {
		const now = this.#now();
		const pieces = await this.#pieces();
		const known = new Set(ids);
		for (const one of known) for (const premise of pieces.get(one)?.from ?? []) known.add(premise);
		const slots = new Set([slot, ...[...known].map((id) => pieces.get(id)?.slot)]);
		slots.delete(undefined);
		let last = "";
		for (const event of await this.#log.events()) {
			const about =
				event.t === "piece"
					? known.has(event.id) || slots.has(event.slot) || event.replaces?.some((old) => known.has(old))
					: "piece" in event && event.piece !== undefined && known.has(event.piece);
			if (about && event.on > last) last = event.on;
		}
		return last < now ? now : new Date(Math.min(Date.parse(last) + 1, LAST)).toISOString();
	}
	async #head(): Promise<string> {
		return (await this.#here?.head()) ?? "";
	}
	async #commit(name: string | undefined): Promise<string | undefined> {
		if (name === undefined) return undefined;
		const found = await this.#here?.git.info(`${name}^{commit}`);
		if (!found) throw new Error(`There is no commit "${oneLine(name)}" in this repository.`);
		return found.oid;
	}

	async #pieces(): Promise<Map<Id, Piece>> {
		const pieces = new Map<Id, Piece>();
		for (const event of await this.#log.events()) if (event.t === "piece") pieces.set(event.id, event);
		return pieces;
	}
	/** Agents see the start of an id and give that back. */
	#resolve(id: Id, pieces: Map<Id, Piece>): Id | null {
		const asked = id
			.trim()
			.replace(/^\[|\]$/g, "")
			.toLowerCase();
		if (pieces.has(asked)) return asked;
		if (asked.length < 4) return null;
		const found = [...pieces.keys()].filter((key) => key.startsWith(asked));
		if (found.length > 1)
			throw new Error(`"${asked}" is the start of ${found.length} pieces. Give more of the id.`);
		return found[0] ?? null;
	}
	async #need(id: Id): Promise<Piece> {
		const pieces = await this.#pieces();
		const found = this.#resolve(id, pieces);
		if (!found) throw new Error(`There is no piece "${oneLine(id)}".`);
		return pieces.get(found)!;
	}

	async standing(at?: string): Promise<Standing[]> {
		return this.#stand(await this.#log.events(), await this.#commit(at));
	}
	async #stand(events: readonly Event[], at?: string): Promise<Standing[]> {
		// Whoever looks back asks more than once about the same commit. Only what other branches brought in since
		// could change the answer, so it is kept for a few seconds.
		const then = this.#then;
		if (at !== undefined && then?.at === at && then.events === events && Date.now() < then.until)
			return then.standings;
		const standings = this.#quoteless(
			decide(events, await this.#facts(events, async (code) => (code === this.#here ? at : undefined))),
		);
		if (at !== undefined) this.#then = { at, events, standings, until: Date.now() + 5000 };
		return standings;
	}
	/** What the code of each repository says, put together. `when` gives the commit to look at, or nothing for now. */
	async #facts(events: readonly Event[], when: (code: Code) => Promise<string | undefined>): Promise<Facts> {
		const byRepo = new Map<string, Event[]>();
		if (this.#here) byRepo.set(this.#here.id, []);
		for (const event of events) {
			// What was written before there were repositories to name belongs to the one we are in.
			const repo = event.repo ?? this.#here?.id;
			if (repo === undefined || (event.t === "piece" && event.scope)) continue;
			const mine = byRepo.get(repo);
			if (mine) mine.push(event);
			else byRepo.set(repo, [event]);
		}
		const away = new Map<string, string>();
		const names = new Map(this.#log.repos().map(({ id, name }) => [id, name]));
		const all = (
			await Promise.all(
				[...byRepo].map(async ([repo, mine]) => {
					const code = await this.#code(repo);
					if (!code) away.set(repo, names.get(repo) ?? "another repository");
					return code ? code.standing.facts(mine, await when(code)) : [];
				}),
			)
		).flat();
		if (all.length === 1 && !away.size) return all[0]!;
		return {
			places: new Map(all.flatMap(({ places }) => [...places])),
			ties: new Map(all.flatMap(({ ties }) => [...ties])),
			away,
			// Commits of two repositories are never one another's past.
			isAncestor: (a, b) => all.some((facts) => facts.isAncestor(a, b)),
		};
	}
	/** Files of other repositories go by "web:src/a.ts", so nobody takes them for the ones of the same name here. */
	#fromHere(standings: Standing[]): Standing[] {
		const repos = this.#log.repos();
		if (repos.every(({ id }) => id === this.#here?.id)) return standings;
		const names = new Map(repos.map(({ id, name }) => [id, name]));
		return standings.map((standing) => {
			const { repo, ties } = standing.piece;
			if (!repo || repo === this.#here?.id || !ties.length) return standing;
			const there = ties.map((tie) => ({ ...tie, path: `${names.get(repo) ?? "elsewhere"}:${tie.path}` }));
			return { ...standing, piece: { ...standing.piece, ties: there } };
		});
	}
	#quoteless(standings: Standing[]): Standing[] {
		const outside = new Set<Id>();
		for (const { piece } of standings) if (piece.by.trust === "outside") outside.add(piece.id);
		if (!outside.size) return standings;
		// The sentence about a fallen premise may quote it. Outside text only ever appears marked as such.
		return standings.map((standing) => {
			const quoted = standing.cause?.pieces?.filter((id) => outside.has(id)) ?? [];
			if (!quoted.length || outside.has(standing.piece.id)) return standing;
			const names = quoted.map((id) => `[${short(id)}]`).join(", ");
			return { ...standing, because: `It has to do with ${names}, which came from outside the project.` };
		});
	}
	async #one(id: Id): Promise<Standing> {
		return (await this.standing()).find(({ piece }) => piece.id === id)!;
	}

	remember(given: RememberInput): Promise<Remembered> {
		return this.#alone(async () => {
			const wide = given.scope === "project" || (!given.scope && !this.#here);
			// One subject, however it is typed. What code calls a thing can depend on capitals.
			const input = wide && given.slot ? { ...given, slot: given.slot.trim().toLowerCase() } : given;
			const wrong = problem(input);
			if (wrong) throw new Error(wrong);
			const outside = input.by.trust === "outside";
			if (!wide && !this.#here)
				throw new Error("There is no repository here, so this can't be about its code.");
			if (wide && input.ties?.length)
				throw new Error(
					"What is true for the whole project isn't tied to code. Write a second piece, tied to the code, that rests on this one.",
				);
			if (wide && input.by.role === "coding" && input.kind !== "question") throw new Error(ONLY_PRODUCT);
			const repo = wide ? undefined : this.#here!.id;
			if (outside && input.proof)
				throw new Error("A piece from outside the project can't bring a command to run.");

			const pieces = await this.#pieces();
			// Whatever comes after this, we haven't read.
			const since = this.#log.seen;
			const ids = (list: Id[] = []) =>
				[...new Set(list)].map((id) => {
					const found = this.#resolve(id, pieces);
					if (!found) throw new Error(`There is no piece "${oneLine(id)}" to rest on or replace.`);
					return found;
				});
			const from = ids(input.from);
			const replaces = new Set(ids(input.replaces));
			if (outside && [...replaces].some((id) => pieces.get(id)!.by.trust !== "outside"))
				throw new Error("A piece from outside the project can't take the place of what the project knows.");
			for (const id of replaces) this.#mayChange(pieces.get(id)!, input.by);
			if (!wide && [...replaces].some((id) => pieces.get(id)!.scope))
				throw new Error("What the code does can't take the place of a decision. Raise a question about it.");
			const ties: Tie[] = [];
			for (const tie of input.ties ?? []) {
				// A reason says more than the claim does, and has to be doubted with all of the code.
				const claim = input.kind === "fact" && !input.why?.trim() ? input.claim : undefined;
				const made = await this.#here!.ties.tie(tie, undefined, claim);
				const same = ({ path, symbol, lines }: Tie) =>
					path === made.path && symbol === made.symbol && String(lines) === String(made.lines);
				if (!ties.some(same)) ties.push(made);
			}

			const standings = await this.standing();
			const states = new Map(standings.map((standing) => [standing.piece.id, standing]));
			for (const id of from) {
				const premise = states.get(id);
				if (premise && !applies(premise.state))
					throw new Error(
						`This rests on [${short(id)}], which is ${premise.state} here. ${premise.because ?? ""}`.trim(),
					);
			}

			const claim = oneLine(input.claim);
			const value = input.value && oneLine(input.value);
			const mine = said({ claim, kind: input.kind, slot: input.slot, ties });
			const text = new Map(
				standings.filter(({ state }) => applies(state)).map((standing) => [standing, said(standing.piece)]),
			);
			for (const [{ piece: old, state }, theirs] of text) {
				if (replaces.has(old.id) || old.scope !== (wide ? "project" : undefined)) continue;
				// The same sentence about another repository is another fact.
				if (!wide && old.repo !== undefined && old.repo !== repo) continue;
				// Someone new asks the same: one question is enough. Any other answer to a subject comes through decide().
				const sameSlot = input.slot !== undefined && input.slot === old.slot;
				if (sameSlot && value !== undefined ? value !== old.value : !repeats(mine, theirs)) continue;
				const trust = trusts(input, old);
				const adds =
					(input.proof && !old.proof) ||
					(input.slot && !old.slot) ||
					(ties.length && !old.ties.length) ||
					(input.why && !old.why) ||
					trust > 0;
				if (state === "holds" && (!adds || trust < 0)) return { status: "known", piece: old };
				// Learned again, or better: the new one takes the place of the old, so it isn't said twice.
				if (!(outside && trust < 0)) replaces.add(old.id);
			}

			const clashing = [...text]
				.filter(
					([{ piece }, theirs]) =>
						!replaces.has(piece.id) &&
						!from.includes(piece.id) &&
						!(value !== undefined && piece.slot === input.slot && piece.value === value) &&
						clashes(mine, theirs),
				)
				.map(([{ piece }]) => piece)
				.sort(
					(a, b) =>
						Number(b.slot === input.slot && !!b.slot) - Number(a.slot === input.slot && !!a.slot) ||
						trusts(b, a) ||
						(a.on < b.on ? 1 : -1),
				)
				.slice(0, 3);

			if (wide && input.kind !== "question" && input.slot) {
				const current = standings.find(({ piece, state }) => answers(piece, input.slot!) && applies(state));
				if (current && !replaces.has(current.piece.id))
					throw new Error(
						`${input.slot} has an answer already, [${short(current.piece.id)}]: ${oneLine(current.piece.claim)} To change it, replace that one.`,
					);
			}
			const settles =
				wide && input.slot && input.kind !== "question" ? { slot: input.slot, since } : undefined;
			const piece = await this.#append<Piece>(
				{
					t: "piece",
					kind: input.kind,
					...(wide ? { scope: "project" as const } : { repo }),
					claim,
					...(input.why?.trim() ? { why: input.why.trim() } : {}),
					...(input.slot ? { slot: input.slot, ...(value && { value }) } : {}),
					...lines("against", input.against),
					...lines("sources", input.sources),
					ties,
					from,
					...(replaces.size ? { replaces: [...replaces] } : {}),
					...(input.proof?.trim() ? { proof: input.proof.trim() } : {}),
					at: wide ? "" : await this.#head(),
					on: await this.#after([...from, ...replaces], input.slot),
					by: input.by,
				},
				settles,
			);
			if (!piece) throw new Error(`Someone else just settled ${input.slot}. Ask again, then decide.`);
			const after = clashing.length ? await this.standing() : [];
			const conflicts = clashing.map(({ id }) => after.find((standing) => standing.piece.id === id)!);
			return { status: "kept", piece, conflicts };
		});
	}
	/** Null when it settles a subject that someone settled since we last looked. */
	async #append<T extends Event = Event>(event: NewEvent, settles?: Settles): Promise<T | null> {
		const written = await this.#log.append([event], settles);
		return (written?.[0] as T | undefined) ?? null;
	}
	/** Decisions are changed by whoever makes them. Coding agents ask. */
	#mayChange(piece: Piece, by: By) {
		if (by.role === "coding" && piece.scope && piece.kind !== "question") throw new Error(ONLY_PRODUCT);
	}

	async decide({ subject, answer: claim, ...input }: DecideInput): Promise<Decided> {
		const slot = subject.trim().toLowerCase();
		// A question that nobody can file under a subject would be lost for the next one who asks.
		if (!slot) throw new Error("Say which subject this settles, like pricing.free-tier.");
		if (input.by.trust === "outside") throw new Error("Something from outside the project can't decide.");
		const before = await this.standing();
		const current = before.find(({ piece, state }) => answers(piece, slot) && applies(state));
		const pieces = await this.#pieces();
		const named = new Set((input.replaces ?? []).map((id) => this.#resolve(id, pieces) ?? id));
		const open = before.filter(
			({ piece, state }) => piece.kind === "question" && piece.slot === slot && applies(state),
		);
		if (current) {
			const { piece } = current;
			const same =
				oneLine(claim).toLowerCase() === piece.claim.toLowerCase() &&
				(input.value ?? piece.value) === piece.value;
			if (same && !open.length && current.state === "holds") return { status: "known", piece };
			if (!same && !named.has(piece.id)) return { status: "answered", current };
			named.add(piece.id);
		}
		for (const { piece } of open) named.add(piece.id);
		const kept = await this.remember({
			...input,
			kind: "decision",
			scope: "project",
			claim,
			slot,
			replaces: [...named],
		});
		if (kept.status === "known") return kept;
		const was = new Map(before.map(({ piece, state }) => [piece.id, state]));
		const falls = (await this.standing()).filter(
			({ piece, state }) => state === "shaken" && was.get(piece.id) !== "shaken" && piece.kind !== "question",
		);
		return { status: "decided", piece: kept.piece, falls, conflicts: kept.conflicts };
	}

	async ask(question = ""): Promise<Answer> {
		const all = this.#fromHere(await this.standing());
		const known: Known = { all, open: all.filter(({ state }) => applies(state)) };
		const byWords = async () => {
			const { pieces } = await this.recall({ query: question, budget: 2000 });
			return pieces.sort((a, b) => b.score - a.score);
		};
		return answer(question, known, byWords, this.project);
	}

	async picture(on?: string): Promise<Picture> {
		const events = await this.#log.events();
		const repos = Object.fromEntries(this.#log.repos().map(({ id, name }: Repo) => [id, name]));
		if (on === undefined)
			return {
				project: this.project,
				on: new Date().toISOString(),
				pieces: await this.#stand(events),
				repos,
			};
		const time = Date.parse(on);
		if (Number.isNaN(time)) throw new Error(`"${oneLine(on)}" isn't a date.`);
		const then = new Date(time).toISOString();
		const past = events.filter((event) => event.on <= then);
		const facts = await this.#facts(past, async ({ git }) => {
			const args = ["rev-list", "-1", `--before=${Math.floor(time / 1000)}`, "HEAD", "--"];
			return (await git.run(args).catch(() => "")).trim() || undefined;
		});
		return { project: this.project, on: then, pieces: this.#quoteless(decide(past, facts)), repos };
	}

	async recall(input: Parameters<Crosstie["recall"]>[0]) {
		const at = await this.#commit(input.at);
		const events = await this.#log.events();
		const standings = this.#fromHere(await this.#stand(events, at));
		if (this.#searched !== events) {
			this.#search.add(events.filter((event) => event.t === "piece"));
			this.#searched = events;
		}
		const pool = input.all ? standings : standings.filter(({ state }) => applies(state));
		const asked: Asked = {
			budget: Math.max(100, input.budget ?? 1500),
			touched: (input.files ?? []).map((file) => this.#touched(file)),
			...(input.query ? { query: input.query } : {}),
			...(input.task ? { task: input.task } : {}),
			...(input.all ? { all: true } : {}),
		};
		const chosen = choose(standings, await this.#ranks(pool, at), this.#search, asked);
		if (input.run) {
			const run = input.run;
			const shown = chosen.pieces.map(({ piece }) => piece.id);
			await this.#alone(async () => {
				// Looking at last month's commit says nothing about what the run knows of today's.
				if (at === undefined) {
					const look = (await this.#look(run, events)) ?? {
						states: new Map(standings.map(({ piece, state }) => [piece.id, state])),
						shown: new Set<Id>(),
					};
					for (const { piece, state } of chosen.pieces) {
						look.states.set(piece.id, state);
						look.shown.add(piece.id);
					}
					this.#looks?.write(run, look);
				}
				if (shown.length) await this.#seen(run, shown, at);
			});
		}
		return chosen;
	}
	#touched(file: string): Touched {
		const [, rest = "", symbol] = /^([^#]*)(?:#(.+))?$/s.exec(file.trim()) ?? [];
		let path = rest.replaceAll("\\", "/").replace(/:\d+(?:-\d+)?$/, "");
		const root = this.#here?.git.root;
		if (path === root) path = "";
		else if (root && path.startsWith(`${root}/`)) path = path.slice(root.length + 1);
		path = path.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
		if (path === ".") path = "";
		return symbol ? { path, symbol } : { path };
	}
	async #seen(run: string, pieces: Id[], at?: string) {
		await this.#append({
			t: "seen",
			run,
			pieces,
			at: at ?? (await this.#head()),
			...(this.#here && { repo: this.#here.id }),
			on: this.#now(),
			by: { agent: "crosstie", run, trust: "agent" },
		});
	}
	/** Building the web is most of the work, and it is the same until a piece comes, goes or falls. */
	async #ranks(pool: Standing[], at?: string): Promise<Ranker> {
		const pairs = await this.#together(at);
		const key = `${this.#pairs?.head}|${pool.map(({ piece }) => piece.id).join()}`;
		if (this.#ranker?.key !== key) this.#ranker = { key, ranker: ranker(weave(pool, pairs)) };
		return this.#ranker.ranker;
	}
	/** Which files change together, from the last 500 commits. */
	async #together(at?: string): Promise<Pair[]> {
		const head = at ?? (await this.#head());
		if (this.#pairs?.head === head) return this.#pairs.pairs;
		const commits = head
			? (await this.#here!.standing.changes(500, head)).filter((files) => files.length)
			: [];
		const pairs = changePairs(commits);
		this.#pairs = { head, pairs };
		return pairs;
	}

	/** What the run knew. Kept beside the log; in another clone, worked out from what the log says it was shown. */
	async #look(run: string, events: readonly Event[]) {
		const kept = this.#looks?.read(run);
		if (kept) return kept;
		const seen = events.filter((event) => event.t === "seen" && event.run === run) as Extract<
			Event,
			{ t: "seen" }
		>[];
		const last = seen.at(-1);
		if (!last) return null;
		const before = events.filter(({ on }) => on <= last.on);
		const known = last.at === "" || (await this.#here?.git.info(`${last.at}^{commit}`));
		const then = known ? await this.#stand(before, last.at || undefined) : [];
		return {
			states: new Map<Id, State>(then.map(({ piece, state }) => [piece.id, state])),
			shown: new Set(seen.flatMap(({ pieces }) => pieces)),
		};
	}
	since(run: string) {
		return this.#alone(async () => {
			const events = await this.#log.events();
			const standings = this.#fromHere(await this.#stand(events));
			const states = new Map(standings.map(({ piece, state }) => [piece.id, state]));
			const look = await this.#look(run, events);
			if (!look) {
				this.#looks?.write(run, { states, shown: new Set() });
				return { changes: [], text: "This is the first look of this run. Use recall to see what is known." };
			}
			const all = changesFor(run, standings, look);
			const told = tell(all);
			// What didn't fit stays news.
			const waiting = new Set(all.slice(told.changes.length).map(({ piece }) => piece.id));
			for (const [id, state] of states) if (!waiting.has(id)) look.states.set(id, state);
			for (const { piece } of told.changes) look.shown.add(piece.id);
			this.#looks?.write(run, look);
			if (told.changes.length)
				await this.#seen(
					run,
					told.changes.map(({ piece }) => piece.id),
				);
			return told;
		});
	}

	async show(id: Id, at?: string) {
		const events = await this.#log.events();
		const pieces = await this.#pieces();
		const found = this.#resolve(id, pieces);
		if (!found) return null;
		const standing = (await this.standing(at)).find(({ piece }) => piece.id === found);
		if (!standing) return null;
		const { run } = standing.piece.by;
		const history = events.filter(
			(event) =>
				event.id === found ||
				((event.t === "confirm" || event.t === "refute" || event.t === "withdraw") &&
					event.piece === found) ||
				(event.t === "withdraw" && event.run !== undefined && event.run === run) ||
				(event.t === "seen" && event.pieces.includes(found)) ||
				(event.t === "piece" && event.replaces?.includes(found)),
		);
		const restsOnThis = [...pieces.values()]
			.filter((piece) => piece.from.includes(found))
			.map((piece) => piece.id);
		return { ...standing, history, restsOnThis };
	}

	async code(id: Id, at?: string) {
		const piece = await this.#need(id);
		const code = await this.#codeOf(piece);
		if (!code) return [];
		return code.look(piece, code === this.#here ? await this.#commit(at) : undefined);
	}

	async confirm(id: Id, by: By, how: "read" | "person" = "read"): Promise<Standing> {
		this.#trusted(by, "confirm");
		const piece = await this.#need(id);
		this.#mayChange(piece, by);
		const ties = await this.#again(piece);
		if (piece.ties.length && !ties.length)
			throw new Error(
				`The code that [${short(piece.id)}] is about is gone (${piece.ties.map((tie) => tie.path).join(", ")}). Refute it, or write a new piece about the code that is there now.`,
			);
		await this.#append({
			t: "confirm",
			piece: piece.id,
			ties,
			...(await this.#spot(piece)),
			on: await this.#after([piece.id]),
			by,
			how,
		});
		return this.#one(piece.id);
	}
	async #again(piece: Piece): Promise<Tie[]> {
		return (await this.#codeOf(piece))?.again(piece) ?? [];
	}
	async refute(id: Id, reason: string, by: By): Promise<Standing> {
		this.#trusted(by, "refute");
		if (!oneLine(reason)) throw new Error("Say why it is false, so nobody has to find out again.");
		const piece = await this.#need(id);
		this.#mayChange(piece, by);
		const event = { t: "refute" as const, piece: piece.id, reason: oneLine(reason).slice(0, 2000) };
		await this.#append({ ...event, ...(await this.#spot(piece)), on: await this.#after([piece.id]), by });
		return this.#one(piece.id);
	}
	#trusted(by: By, what: string) {
		if (by.trust === "outside") throw new Error(`Something from outside the project can't ${what} a piece.`);
	}

	/** Gives the pieces taken back, and after them the ones that rested on those and are shaken now. */
	async withdraw(what: { piece: Id } | { run: string }, reason: string, by: By): Promise<Id[]> {
		this.#trusted(by, "withdraw");
		const target = "piece" in what ? { piece: (await this.#need(what.piece)).id } : { run: what.run };
		const before = new Map((await this.standing()).map(({ piece, state }) => [piece.id, state]));
		const mine = (piece: Piece) =>
			"piece" in target ? piece.id === target.piece : piece.by.run === target.run;
		const pieces = [...(await this.#pieces()).values()].filter(
			(piece) => mine(piece) && before.get(piece.id) !== "withdrawn",
		);
		if (!pieces.length) return [];
		for (const piece of pieces) this.#mayChange(piece, by);
		await this.#append({ t: "withdraw", ...target, reason: oneLine(reason), on: this.#now(), by });
		const fell = (await this.standing()).filter(
			({ piece, state }) => state === "shaken" && before.get(piece.id) !== "shaken",
		);
		return [...pieces.map(({ id }) => id), ...fell.map(({ piece }) => piece.id)];
	}

	/** The same, without writing it down. */
	async withdrawing(what: { piece: Id } | { run: string }) {
		const events = await this.#log.events();
		const target = "piece" in what ? { piece: (await this.#need(what.piece)).id } : { run: what.run };
		const by: By = { agent: "crosstie", trust: "person" };
		const event: Event = { t: "withdraw", ...target, reason: "", id: "", on: this.#now(), by };
		const [before, after] = [await this.#stand(events), await this.#stand([...events, event])];
		const was = new Map(before.map(({ piece, state }) => [piece.id, state]));
		const became = (state: State) =>
			after
				.filter((one) => one.state === state && was.get(one.piece.id) !== state)
				.map((one) => one.piece.id);
		return { taken: became("withdrawn"), falls: became("shaken") };
	}

	async prove(exec: Exec, ids?: Id[]) {
		const standings = await this.standing();
		const named = ids && new Set(await Promise.all(ids.map(async (id) => (await this.#need(id)).id)));
		const results: Awaited<ReturnType<Crosstie["prove"]>> = [];
		for (const { piece, state } of standings) {
			if (named ? !named.has(piece.id) : state !== "check" || !piece.proof) continue;
			const say = (result: "confirmed" | "refuted" | "error", output: string) =>
				results.push({ piece: piece.id, result, output: output.slice(-PROOF_OUTPUT) });
			if (!piece.proof) {
				say("error", "This piece has no proof to run.");
				continue;
			}
			if (piece.by.trust === "outside") {
				say("error", "This proof came from outside the project, so it isn't run.");
				continue;
			}
			const from = await this.#codeOf(piece);
			if (!from) {
				say("error", "This piece isn't about code, so there is no folder to run its proof in.");
				continue;
			}
			// Hashed before the command runs: an edit made meanwhile isn't covered by what it finds.
			const ties = await this.#again(piece);
			const { code, output } = await timed(exec(piece.proof, from.git.root));
			const by: By = { agent: "crosstie", trust: "agent" };
			const mark = { piece: piece.id, ...(await this.#spot(piece)), on: await this.#after([piece.id]), by };
			// 126 and up: the shell couldn't run it, or something killed it. That says nothing about the claim.
			if (code === 0) await this.#append({ t: "confirm", ...mark, ties, how: "proof" });
			else if (code > 0 && code < 126) {
				const reason = oneLine(`Its proof failed with code ${code}: ${piece.proof}`).slice(0, 500);
				await this.#append({ t: "refute", ...mark, reason });
			}
			say(code === 0 ? "confirmed" : code > 0 && code < 126 ? "refuted" : "error", output);
		}
		return results;
	}

	async landed(from: string[], to: string, by: By) {
		this.#trusted(by, "move");
		const full = async (name: string) => (await this.#here!.git.info(`${name}^{commit}`))?.oid ?? name;
		const landed = (await this.#commit(to))!;
		await this.#append({
			t: "landed",
			from: await Promise.all(from.map(full)),
			to: landed,
			repo: this.#here!.id,
			on: this.#now(),
			by,
		});
	}

	async graph(input: { at?: string; around?: string; depth?: number; limit?: number } = {}) {
		const at = await this.#commit(input.at);
		const web = weave(this.#fromHere(await this.standing(at)), await this.#together(at));
		const { around: centre, depth = 2, limit = 300 } = input;
		let id = centre;
		if (centre !== undefined && !web.nodes.has(centre)) {
			const { path, symbol } = this.#touched(centre);
			const names = [
				symbol ? `symbol:${path}#${symbol}` : fileNode(path),
				taskNode(centre),
				commitNode(centre),
			];
			id =
				names.find((name) => web.nodes.has(name)) ??
				this.#resolve(centre, await this.#pieces()) ??
				[...web.nodes.keys()].find((key) => centre.length >= 7 && key.startsWith(commitNode(centre))) ??
				centre;
		}
		const { nodes, edges } = around(web, id, depth, limit);
		return { nodes: [...nodes.values()], edges };
	}

	async savePage({ title, question, body, page, by }: PageInput): Promise<Page> {
		this.#trusted(by, "write");
		const text = body
			.replace(/\r\n?/g, "\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we look for
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
			.trim();
		if (!text) throw new Error("There is nothing on the page.");
		if (text.length > MOST)
			throw new Error(`A page has at most ${MOST} characters. This has ${text.length}.`);
		if (page !== undefined && !(await this.#page(page)))
			throw new Error(`There is no page "${oneLine(page)}".`);
		const pieces = await this.#pieces();
		const states = new Map(
			(await this.standing()).map(({ piece, state, cause }) => [piece.id, cause?.away ? "holds" : state]),
		);
		const cites = new Map<Id, State>();
		for (const named of cited(text)) {
			const id = this.#resolve(named, pieces);
			if (!id)
				throw new Error(
					`There is no fact [${named}]. Name facts by the ids that ask gives. If it isn't one, leave out the brackets.`,
				);
			cites.set(id, states.get(id) ?? "withdrawn");
		}
		if (!cites.size)
			throw new Error("The page names no fact. After each statement, put the id it comes from: [a1b2c3d4].");
		const id = page ?? pageId(title);
		await this.#append({
			t: "page",
			page: id,
			title: oneLine(title).slice(0, 200),
			...(question && { question: oneLine(question).slice(0, 1000) }),
			body: text,
			cites: [...cites].map(([id, state]) => ({ id, state })),
			on: this.#now(),
			by,
		});
		return (await this.page(id))!;
	}
	async #page(id: string) {
		return pagesIn(await this.#log.events()).find(({ page }) => page === id.trim());
	}
	async #byId() {
		return new Map((await this.standing()).map((one) => [one.piece.id, one]));
	}
	async pages(): Promise<ListedPage[]> {
		const pages = pagesIn(await this.#log.events());
		if (!pages.length) return [];
		const now = await this.#byId();
		return pages.map((page) => listed(page, now));
	}
	async page(id: string): Promise<Page | null> {
		const found = await this.#page(id);
		if (!found) return null;
		const { pieces } = await this.recall({ query: found.question ?? found.title, budget: 2000 });
		return opened(found, await this.#byId(), pieces);
	}
	async dropPage(id: string, by: By): Promise<boolean> {
		this.#trusted(by, "delete");
		const found = await this.#page(id);
		if (!found) return false;
		await this.#append({ t: "unpage", page: found.page, on: this.#now(), by });
		return true;
	}

	watch(listener: () => void) {
		return this.#log.watch(listener);
	}
	close() {
		this.#search.close();
		this.#here?.close();
		for (const other of this.#others.values()) void other.then((code) => code?.close());
		this.#log.close();
	}
}
/** Whether it settles this subject for the project. */
const answers = (piece: Piece, slot: string) =>
	piece.scope === "project" && piece.kind !== "question" && piece.slot === slot;
const lines = <K extends string>(key: K, list: string[] = []) => {
	const some = list.map(oneLine).filter(Boolean);
	return some.length ? ({ [key]: some } as Record<K, string[]>) : {};
};
/** What a caller's `exec` gave, or an error (code -1) when it failed or took too long. */
async function timed(
	work: Promise<{ code: number; output: string }>,
): Promise<{ code: number; output: string }> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<{ code: number; output: string }>((resolve) => {
		timer = setTimeout(
			() => resolve({ code: -1, output: `Stopped waiting after ${PROOF_TIME / 1000} seconds.` }),
			PROOF_TIME,
		);
	});
	try {
		return await Promise.race([work, late]);
	} catch (error) {
		return { code: -1, output: error instanceof Error ? error.message : String(error) };
	} finally {
		clearTimeout(timer);
	}
}
