export type * from "./types.ts";

import { Git } from "./git.ts";
import { Log, type NewEvent } from "./log.ts";
import { codeOf } from "./look.ts";
import { Looks } from "./looks.ts";
import {
	type Asked,
	applies,
	changesFor,
	choose,
	Search,
	short,
	type Touched,
	tell,
	trusts,
} from "./recall.ts";
import { openStanding } from "./standing.ts";
import { clashes, oneLine, problem, repeats, said } from "./text.ts";
import { openTies, TieError } from "./ties.ts";
import type {
	By,
	Crosstie,
	Event,
	Exec,
	Id,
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

/** Opens the memory of the git repository that `path` is in, worktrees included: they all share one. */
export async function open(path: string): Promise<Crosstie> {
	const git = await Git.open(path);
	try {
		const log = await Log.open(git);
		return new Memory(git, log);
	} catch (error) {
		git.close();
		throw error;
	}
}

class Memory implements Crosstie {
	readonly #git: Git;
	readonly #log: Log;
	readonly #ties;
	readonly #standing;
	readonly #search = new Search();
	readonly #looks: Looks;
	#searched: readonly Event[] | null = null;
	#pairs: { head: string; pairs: Pair[] } | null = null;
	#ranker: { key: string; ranker: Ranker } | null = null;
	#then: { at: string; events: readonly Event[]; standings: Standing[]; until: number } | null = null;
	#last = 0;
	#queue: Promise<unknown> = Promise.resolve();

	constructor(git: Git, log: Log) {
		this.#git = git;
		this.#log = log;
		this.#ties = openTies(git);
		this.#standing = openStanding(git, this.#ties);
		this.#looks = new Looks(git.common);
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
		return (await this.#git.info("HEAD^{commit}"))?.oid ?? "";
	}
	async #commit(name: string | undefined): Promise<string | undefined> {
		if (name === undefined) return undefined;
		const found = await this.#git.info(`${name}^{commit}`);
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
		const standings = this.#quoteless(await this.#standing.at(events, at));
		if (at !== undefined) this.#then = { at, events, standings, until: Date.now() + 5000 };
		return standings;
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

	remember(input: RememberInput): Promise<Remembered> {
		return this.#alone(async () => {
			const wrong = problem(input);
			if (wrong) throw new Error(wrong);
			const outside = input.by.trust === "outside";
			if (outside && input.proof)
				throw new Error("A piece from outside the project can't bring a command to run.");

			const pieces = await this.#pieces();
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
			const ties: Tie[] = [];
			for (const tie of input.ties ?? []) {
				const made = await this.#ties.tie(tie);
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
				if (replaces.has(old.id)) continue;
				const sameSlot = input.slot !== undefined && input.slot === old.slot;
				if (sameSlot ? value !== old.value : !repeats(mine, theirs)) continue;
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
						!replaces.has(piece.id) && !from.includes(piece.id) && clashes(mine, theirs),
				)
				.map(([{ piece }]) => piece)
				.sort(
					(a, b) =>
						Number(b.slot === input.slot && !!b.slot) - Number(a.slot === input.slot && !!a.slot) ||
						trusts(b, a) ||
						(a.on < b.on ? 1 : -1),
				)
				.slice(0, 3);

			const piece = await this.#append<Piece>({
				t: "piece",
				kind: input.kind,
				claim,
				...(input.why?.trim() ? { why: input.why.trim() } : {}),
				...(input.slot ? { slot: input.slot, value: value! } : {}),
				ties,
				from,
				...(replaces.size ? { replaces: [...replaces] } : {}),
				...(input.proof?.trim() ? { proof: input.proof.trim() } : {}),
				at: await this.#head(),
				on: await this.#after([...from, ...replaces], input.slot),
				by: input.by,
			});
			const after = clashing.length ? await this.standing() : [];
			const conflicts = clashing.map(({ id }) => after.find((standing) => standing.piece.id === id)!);
			return { status: "kept", piece, conflicts };
		});
	}
	async #append<T extends Event = Event>(event: NewEvent): Promise<T> {
		const [written] = await this.#log.append([event]);
		return written as T;
	}

	async recall(input: Parameters<Crosstie["recall"]>[0]) {
		const at = await this.#commit(input.at);
		const events = await this.#log.events();
		const standings = await this.#stand(events, at);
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
					this.#looks.write(run, look);
				}
				if (shown.length) await this.#seen(run, shown, at);
			});
		}
		return chosen;
	}
	#touched(file: string): Touched {
		const [, rest = "", symbol] = /^([^#]*)(?:#(.+))?$/s.exec(file.trim()) ?? [];
		let path = rest.replaceAll("\\", "/").replace(/:\d+(?:-\d+)?$/, "");
		if (path === this.#git.root) path = "";
		else if (path.startsWith(`${this.#git.root}/`)) path = path.slice(this.#git.root.length + 1);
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
		let commits: string[][] = [];
		if (head) {
			const args = ["log", "-500", "--no-merges", "--no-renames", "--name-only", "-z", "--format=%x01", head];
			const text = await this.#git.run(args, {});
			commits = text
				.split("\x01")
				.map((part) =>
					part
						.split("\0")
						.map((name) => name.replace(/^\n/, ""))
						.filter(Boolean),
				)
				.filter((files) => files.length);
		}
		const pairs = changePairs(commits);
		this.#pairs = { head, pairs };
		return pairs;
	}

	/** What the run knew. Kept beside the log; in another clone, worked out from what the log says it was shown. */
	async #look(run: string, events: readonly Event[]) {
		const kept = this.#looks.read(run);
		if (kept) return kept;
		const seen = events.filter((event) => event.t === "seen" && event.run === run) as Extract<
			Event,
			{ t: "seen" }
		>[];
		const last = seen.at(-1);
		if (!last) return null;
		const before = events.filter(({ on }) => on <= last.on);
		const known = last.at === "" || (await this.#git.info(`${last.at}^{commit}`));
		const then = known ? await this.#stand(before, last.at || undefined) : [];
		return {
			states: new Map<Id, State>(then.map(({ piece, state }) => [piece.id, state])),
			shown: new Set(seen.flatMap(({ pieces }) => pieces)),
		};
	}
	since(run: string) {
		return this.#alone(async () => {
			const events = await this.#log.events();
			const standings = await this.#stand(events);
			const states = new Map(standings.map(({ piece, state }) => [piece.id, state]));
			const look = await this.#look(run, events);
			if (!look) {
				this.#looks.write(run, { states, shown: new Set() });
				return { changes: [], text: "This is the first look of this run. Use recall to see what is known." };
			}
			const all = changesFor(run, standings, look);
			const told = tell(all);
			// What didn't fit stays news.
			const waiting = new Set(all.slice(told.changes.length).map(({ piece }) => piece.id));
			for (const [id, state] of states) if (!waiting.has(id)) look.states.set(id, state);
			for (const { piece } of told.changes) look.shown.add(piece.id);
			this.#looks.write(run, look);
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
		return codeOf(this.#git, this.#ties, await this.#need(id), await this.#commit(at));
	}

	async confirm(id: Id, by: By, how: "read" | "person" = "read"): Promise<Standing> {
		this.#trusted(by, "confirm");
		const piece = await this.#need(id);
		const ties = await this.#again(piece);
		if (piece.ties.length && !ties.length)
			throw new Error(
				`The code that [${short(piece.id)}] is about is gone (${piece.ties.map((tie) => tie.path).join(", ")}). Refute it, or write a new piece about the code that is there now.`,
			);
		await this.#append({
			t: "confirm",
			piece: piece.id,
			ties,
			at: await this.#head(),
			on: await this.#after([piece.id]),
			by,
			how,
		});
		return this.#one(piece.id);
	}
	/** The piece's ties as the code is now, without the ones that are gone. */
	async #again(piece: Piece): Promise<Tie[]> {
		const ties: Tie[] = [];
		for (const { hash: _hash, ...tie } of piece.ties) {
			try {
				ties.push(await this.#ties.tie(tie));
			} catch (error) {
				// That part of the code is no longer there to be about.
				if (!(error instanceof TieError)) throw error;
			}
		}
		return ties;
	}
	async refute(id: Id, reason: string, by: By): Promise<Standing> {
		this.#trusted(by, "refute");
		if (!oneLine(reason)) throw new Error("Say why it is false, so nobody has to find out again.");
		const piece = await this.#need(id);
		const event = { t: "refute" as const, piece: piece.id, reason: oneLine(reason).slice(0, 2000) };
		await this.#append({ ...event, at: await this.#head(), on: await this.#after([piece.id]), by });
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
			// Hashed before the command runs: an edit made meanwhile isn't covered by what it finds.
			const ties = await this.#again(piece);
			const { code, output } = await timed(exec(piece.proof, this.#git.root));
			const by: By = { agent: "crosstie", trust: "agent" };
			const mark = { piece: piece.id, at: await this.#head(), on: await this.#after([piece.id]), by };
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
		const full = async (name: string) => (await this.#git.info(`${name}^{commit}`))?.oid ?? name;
		const landed = (await this.#commit(to))!;
		await this.#append({
			t: "landed",
			from: await Promise.all(from.map(full)),
			to: landed,
			on: this.#now(),
			by,
		});
	}

	async graph(input: { at?: string; around?: string; depth?: number; limit?: number } = {}) {
		const at = await this.#commit(input.at);
		const web = weave(await this.standing(at), await this.#together(at));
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

	sync(remote?: string) {
		return this.#log.sync(remote);
	}
	watch(listener: () => void) {
		return this.#log.watch(listener);
	}
	close() {
		this.#search.close();
		this.#standing.close();
		this.#ties.close();
		this.#log.close();
		this.#git.close();
	}
}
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
