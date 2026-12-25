// What holds, worked out from the events and what git says about them. No git here: a pure function.

import type { Event, Id, Piece, Standing, State, Tie } from "./types.ts";

/** Where a commit that an event was written on stands, seen from the commit we are on. */
export type Place =
	/** It counts. `commit` is the one that brought it here: itself, or what it was squashed or rebased into. */
	| { is: "here"; commit: string }
	| { is: "undone"; by: string }
	/** `after`: we stand on an older commit. `other`: another branch. `missing`: git doesn't have it. */
	| { is: "elsewhere"; why: "after" | "other" | "missing" }
	/** A shallow clone: its history ends before the answer. Or a repository that isn't on this machine. */
	| { is: "unknown"; repo?: string };

/** A point in the history, and on the clock for what happened on the same commit or on parallel ones. */
export type Moment = { commit?: string; on: string };

export type TieFact = {
	state: "same" | "moved" | "changed" | "gone";
	/** Where it is, when that isn't where the tie says. */
	now?: string;
	/** The last change of its file here. */
	changed?: Moment;
	/** The code it describes came with `commit`, and `by` reverted that. */
	undone?: { commit: string; by: string };
	/** It describes work that wasn't committed yet, and no commit here ever had it. */
	never?: boolean;
};

export type Facts = {
	/** By commit id. An event with `at: ""` was written before the first commit, and counts everywhere. */
	places: ReadonlyMap<string, Place>;
	/** By tieKey(). A tie that isn't there is the same as it was. */
	ties: ReadonlyMap<string, TieFact>;
	/** Repositories of the project that aren't on this machine, with their names. Their code can't be looked at. */
	away?: ReadonlyMap<string, string>;
	/** Is commit `a` in the history of commit `b`? Asked only about commits that are here. */
	isAncestor(a: string, b: string): boolean;
};

/** A tie and the commit it was made on: the same hash can be unfinished work on one and committed on another. */
export const tieKey = (tie: Tie, { at, repo }: { at: string; repo?: string }) =>
	JSON.stringify([tie.path, tie.symbol, tie.lines, tie.hash, at, repo]);

type Confirm = Extract<Event, { t: "confirm" }>;
type Refute = Extract<Event, { t: "refute" }>;
type Withdraw = Extract<Event, { t: "withdraw" }>;
type Own = Omit<Standing, "piece"> & {
	/** Since when it doesn't hold. A confirmation of what rests on it, made later, knew about that. */
	fell?: Moment;
};

export const short = (commit: string) => commit.slice(0, 7);
const what = (tie: Tie) => (tie.signature ? `The signature of ${tieName(tie)}` : tieName(tie));
export const tieName = (tie: Tie) =>
	tie.symbol ? `${tie.path}#${tie.symbol}` : tie.lines ? `${tie.path}:${tie.lines.join("-")}` : tie.path;

/** Text from outside is never quoted in a reason: a reason reads as our own words. */
const quote = (piece: Piece) =>
	piece.by.trust === "outside" ? "a piece from outside" : `“${piece.claim.replace(/\s+/g, " ").trim()}”`;
const said = (reason: string) => {
	const text = reason.replace(/\s+/g, " ").trim();
	return text && !/[.!?]$/.test(text) ? `${text}.` : text;
};

export function decide(events: readonly Event[], facts: Facts): Standing[] {
	const pieces = new Map<Id, Piece>();
	for (const event of events) if (event.t === "piece") pieces.set(event.id, event);

	// What came from a web page or an issue can't overrule a person or an agent.
	const mayTouch = (event: Event, piece: Piece) =>
		event.by.trust !== "outside" || piece.by.trust === "outside";
	const about = <E extends Confirm | Refute | Withdraw>(t: E["t"]) => {
		const found = new Map<Id, E[]>();
		for (const event of events) {
			if (event.t !== t || !("piece" in event) || !event.piece) continue;
			const piece = pieces.get(event.piece);
			if (piece && mayTouch(event, piece)) push(found, piece.id, event as E);
		}
		return found;
	};
	const confirms = about<Confirm>("confirm");
	const refutes = about<Refute>("refute");
	const withdraws = about<Withdraw>("withdraw");
	const runs = new Map<string, Withdraw>();
	for (const event of events) {
		if (event.t !== "withdraw" || !event.run) continue;
		if (event.by.trust !== "outside" || !runs.has(event.run)) runs.set(event.run, event);
	}

	const place = ({ at, repo }: { at: string; repo?: string }): Place => {
		const away = repo === undefined ? undefined : facts.away?.get(repo);
		if (away !== undefined) return { is: "unknown", repo: away };
		return at === ""
			? { is: "here", commit: "" }
			: (facts.places.get(at) ?? { is: "elsewhere", why: "missing" });
	};
	const tieFact = (tie: Tie, event: Piece | Confirm): TieFact =>
		facts.ties.get(tieKey(tie, event)) ?? { state: "same" };
	const broken = (event: Piece | Confirm) =>
		event.ties.filter((tie) => !["same", "moved"].includes(tieFact(tie, event).state));
	/** When an event entered this history, or null when it isn't part of it. Untouched code vouches for itself. */
	const entered = (event: Piece | Confirm | Refute): Moment | null => {
		// About the project as a whole: no commit has a say in it, only the clock.
		if ((event.t === "piece" ? event : pieces.get(event.piece))?.scope) return { on: event.on };
		const where = place(event);
		if (where.is === "here") return { commit: where.commit, on: event.on };
		// Its code can't be seen from here, but what people said about it is known, and in which order.
		if (where.is === "unknown" && where.repo !== undefined) return { on: event.on };
		if (event.t === "refute" || event.ties.length === 0 || broken(event).length > 0) return null;
		const last = event.ties
			.map((tie) => tieFact(tie, event).changed?.commit)
			.filter((commit) => commit !== undefined);
		return { commit: newestCommit(last), on: event.on };
	};
	const newestCommit = (commits: string[]) =>
		commits.reduce<string | undefined>(
			(best, commit) => (best === undefined || before(best, commit) ? commit : best),
			undefined,
		);
	/** Strictly earlier in the history. */
	const before = (a: string, b: string) => a !== b && (a === "" || (b !== "" && facts.isAncestor(a, b)));
	/** The newest: not followed by another one in the history, and then the latest by the clock. */
	const newest = <T extends { when: Moment; id: Id }>(list: T[]): T | undefined => {
		if (list.length < 2) return list[0];
		// By commit first, so a thousand pieces on one commit cost one look at the history.
		const commits = [...new Set(list.map((item) => item.when.commit))].filter((c) => c !== undefined);
		const tips: string[] = [];
		for (const commit of commits) {
			if (tips.some((tip) => before(commit, tip))) continue;
			for (let i = tips.length - 1; i >= 0; i--) if (before(tips[i]!, commit)) tips.splice(i, 1);
			tips.push(commit);
		}
		return list
			.filter((item) => item.when.commit === undefined || tips.includes(item.when.commit))
			.reduce((a, b) => (a.when.on < b.when.on || (a.when.on === b.when.on && a.id < b.id) ? b : a));
	};
	const isLater = (a: { when: Moment; id: Id }, b: { when: Moment; id: Id }) => newest([a, b]) === a;

	const present = new Map<Id, Moment>();
	const vouched = new Map<Id, { event: Confirm; when: Moment; id: Id }[]>();
	const states = new Map<Id, Own>();

	for (const piece of pieces.values()) {
		const struck =
			withdraws.get(piece.id)?.[0] ??
			(piece.by.run && runs.has(piece.by.run) && mayTouch(runs.get(piece.by.run)!, piece)
				? runs.get(piece.by.run)
				: undefined);
		if (struck) {
			const what = struck.piece ? "It was taken back" : "Everything this run wrote was taken back";
			const why = struck.by.trust === "outside" ? "" : said(struck.reason);
			states.set(piece.id, {
				state: "withdrawn",
				because: why ? `${what}: ${why}` : `${what}.`,
				fell: { on: struck.on },
			});
			continue;
		}

		const when = entered(piece);
		if (!when) {
			states.set(piece.id, notHere(piece, place(piece)));
			continue;
		}

		const counted = (confirms.get(piece.id) ?? []).flatMap((event) => {
			const moment = entered(event);
			return moment ? [{ event, when: moment, id: event.id }] : [];
		});
		vouched.set(piece.id, counted);
		const last = newest(counted);
		const confirmed = last && { at: last.event.at, on: last.event.on, how: last.event.how };

		const against = newest(
			(refutes.get(piece.id) ?? []).flatMap((event) => {
				const moment = entered(event);
				return moment ? [{ event, when: moment, id: event.id }] : [];
			}),
		);
		if (against && !(last && isLater(last, against))) {
			const why = against.event.by.trust === "outside" ? "" : said(against.event.reason);
			states.set(piece.id, {
				state: "refuted",
				because: why ? `It was found to be false: ${why}` : "It was found to be false.",
				cause: against.when.commit ? { commit: against.when.commit } : undefined,
				confirmed,
				fell: against.when,
			});
			continue;
		}

		const where = place(piece);
		const own: Own =
			!piece.scope && where.is === "unknown" && where.repo !== undefined
				? {
						state: "check",
						because: `It is about code in ${where.repo}, which isn't on this machine.`,
						cause: { away: where.repo },
					}
				: code(piece, counted, last?.event);
		if (own.state !== "undone" && own.state !== "elsewhere") present.set(piece.id, when);
		states.set(piece.id, { ...own, confirmed });
	}

	retire();
	shake();
	return [...pieces.values()].map((piece) => {
		const { state, because, cause, confirmed } = states.get(piece.id)!;
		const now = state === "holds" ? piece.ties.flatMap((tie) => tieFact(tie, piece).now ?? []) : [];
		return {
			piece,
			state,
			...(now.length > 0 && { now }),
			...(because && { because }),
			...(cause && { cause }),
			...(confirmed && { confirmed }),
		};
	});

	function notHere(piece: Piece, where: Place): Own {
		const code = piece.ties.length > 0 ? ", and the code it describes isn't here either" : "";
		if (where.is === "undone") {
			return {
				state: "undone",
				because: `The commit it was learned on, ${short(piece.at)}, was reverted by ${short(where.by)}.`,
				cause: { commit: where.by },
				fell: { commit: where.by, on: "" },
			};
		}
		if (where.is === "unknown") {
			return {
				state: "check",
				because: `This clone is shallow, so git can't tell whether commit ${short(piece.at)}, where it was learned, is part of this history.`,
				fell: { on: "" },
			};
		}
		const why =
			where.is === "elsewhere" && where.why === "after"
				? `It was learned later, on commit ${short(piece.at)}${code}.`
				: where.is === "elsewhere" && where.why === "missing"
					? `It was learned on commit ${short(piece.at)}, which this repository doesn't have${code}.`
					: `It was learned on commit ${short(piece.at)}, on a branch that isn't part of this history${code}.${
							code ? "" : " If that branch was squashed, git kept no sign of it."
						}`;
		return { state: "elsewhere", because: why, fell: { on: "" } };
	}

	/** Compares the code with what the piece, or anyone who confirmed it since, saw. */
	function code(piece: Piece, counted: { event: Confirm }[], last: Confirm | undefined): Own {
		if (piece.ties.length === 0) return { state: "holds" };
		// A confirmation that looked at no code says nothing about the code.
		const seen = [piece, ...counted.map((c) => c.event)].filter((event) => event.ties.length > 0);
		if (seen.some((event) => broken(event).length === 0)) return { state: "holds" };

		const base = last && last.ties.length > 0 ? last : seen.at(-1)!;
		const ties = broken(base);
		const known = ties.map((tie) => ({ tie, ...tieFact(tie, base) }));
		const back = known.find((fact) => fact.undone);
		if (back?.undone) {
			const { commit, by } = back.undone;
			return {
				state: "undone",
				because: `${tieName(back.tie)} came with commit ${short(commit)}, which was reverted by ${short(by)}.`,
				cause: { commit: by, ties },
				fell: { commit: by, on: "" },
			};
		}
		const unborn = known.find((fact) => fact.never);
		if (unborn && base === piece) {
			return {
				state: "elsewhere",
				because: `It describes ${tieName(unborn.tie)} in work that wasn't committed yet, and that never became part of this history.`,
				cause: { ties },
				fell: { on: "" },
			};
		}
		const since = base.at ? ` since commit ${short(base.at)}` : "";
		const [first] = known as [(typeof known)[number]];
		const others = known.length > 1 ? `, and so did ${known.length - 1} more` : "";
		return {
			state: "check",
			because:
				first.state === "gone"
					? `${tieName(first.tie)} is gone${since}.`
					: `${what(first.tie)} changed${since}${others}.`,
			cause: { ties },
			fell: latest(known.map((fact) => fact.changed)),
		};
	}

	function latest(moments: (Moment | undefined)[]): Moment | undefined {
		// One change that we can't place, and nobody can claim to have known about all of them.
		if (moments.some((moment) => !moment)) return undefined;
		return newest(moments.map((moment) => ({ when: moment!, id: "" })))?.when;
	}

	/** Newer pieces take the place of older ones, when both are here. */
	function retire() {
		const alive = (id: Id) => present.has(id);
		const item = (id: Id) => ({ id, when: present.get(id)! });
		const replacers = new Map<Id, Id[]>();
		for (const id of present.keys()) {
			const piece = pieces.get(id)!;
			for (const old of piece.replaces ?? []) {
				if (old !== id && alive(old) && mayTouch(piece, pieces.get(old)!)) push(replacers, old, id);
			}
		}
		const reaches = (from: Id, to: Id) => {
			const seen = new Set([from]);
			for (const id of seen) {
				if (id === to) return true;
				for (const next of replacers.get(id) ?? []) seen.add(next);
			}
			return false;
		};
		const retired = new Map<Id, Id>();
		for (const [old, list] of replacers) {
			// Pieces that replace each other in a circle: the newest one stays.
			const valid = list.filter((id) => !reaches(id, old) || isLater(item(id), item(old)));
			const by = newest(valid.map(item));
			if (by) retired.set(old, by.id);
		}
		const slots = new Map<string, Id[]>();
		for (const id of present.keys()) {
			const { slot, scope, repo = "" } = pieces.get(id)!;
			// What was decided, and what each repository's code says, are kept apart: when they differ, both are news.
			if (slot && !retired.has(id)) push(slots, scope ? slot : `${repo}\0${slot}`, id);
		}
		for (const all of slots.values()) {
			if (all.length < 2) continue;
			// A question answers nothing. It stays open until an answer comes after it.
			const ids = all.filter((id) => pieces.get(id)!.kind !== "question");
			if (!ids.length) continue;
			const trusted = ids.filter((id) => pieces.get(id)!.by.trust !== "outside");
			const winner = newest((trusted.length > 0 ? trusted : ids).map(item))!.id;
			for (const id of all) {
				const open = pieces.get(id)!.kind === "question" && !isLater(item(winner), item(id));
				if (id !== winner && !open) retired.set(id, winner);
			}
		}
		for (const [id, by] of retired) {
			const [old, now] = [pieces.get(id)!, pieces.get(by)!];
			const value =
				old.slot && old.slot === now.slot && now.value !== undefined && now.by.trust !== "outside";
			const same = value && old.value === now.value;
			states.set(id, {
				state: "replaced",
				because: !value
					? `A newer piece took its place: ${quote(now)}.`
					: same
						? `A newer piece says the same: ${old.slot} is ${now.value}.`
						: `A newer piece says that ${old.slot} is ${now.value}${old.value === undefined ? "" : `, not ${old.value}`}.`,
				cause: { pieces: [by] },
				confirmed: states.get(id)!.confirmed,
				fell: present.get(by),
			});
		}
	}

	/** What rests on something that fell doesn't stand by itself, unless someone confirmed it after that. */
	function shake() {
		const resting = new Map<Id, Id[]>();
		for (const piece of pieces.values()) for (const id of new Set(piece.from)) push(resting, id, piece.id);
		// That we can't look is no reason to doubt what rests on it.
		const queue = [...states]
			.filter(([, own]) => own.state !== "holds" && !own.cause?.away)
			.map(([id]) => id);
		// Grows while we walk it. Each piece enters once, so a circle ends.
		for (const id of queue) {
			const { fell, state } = states.get(id)!;
			for (const next of resting.get(id) ?? []) {
				const own = states.get(next)!;
				if (own.state !== "holds" && own.state !== "shaken") continue;
				// What is decided is the same for everyone, whichever branch they happen to be on.
				if (pieces.get(next)!.scope && state === "elsewhere") continue;
				if (next === id || vouched.get(next)?.some(({ when }) => knew(when, fell))) continue;
				if (own.state === "shaken") {
					if (!own.cause!.pieces!.includes(id)) own.cause!.pieces!.push(id);
					continue;
				}
				states.set(next, {
					state: "shaken",
					because: `It rests on ${quote(pieces.get(id)!)}, which ${FELL[state]}.`,
					cause: { pieces: [id] },
					confirmed: own.confirmed,
					fell,
				});
				queue.push(next);
			}
		}
	}

	function knew(when: Moment, fell: Moment | undefined) {
		if (!fell) return false;
		if (fell.commit === undefined || when.commit === undefined || fell.commit === when.commit) {
			return when.on > fell.on;
		}
		if (before(fell.commit, when.commit)) return true;
		return !before(when.commit, fell.commit) && fell.on !== "" && when.on > fell.on;
	}
}

const FELL: Record<State, string> = {
	holds: "holds",
	check: "may be out of date",
	shaken: "rests on something that no longer holds",
	replaced: "was replaced",
	refuted: "was found to be false",
	undone: "was undone by a revert",
	elsewhere: "isn't part of this history",
	withdrawn: "was taken back",
};

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}
