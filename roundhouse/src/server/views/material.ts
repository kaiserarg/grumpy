// What a model is given to answer from: the facts for the question, numbered, with how each of them stands.
import type { Crosstie, Id, Standing } from "crosstie";

/** About 10,000 tokens. Enough for a few hundred facts, and every model that is worth asking can read it. */
const ROOM = 40_000;
const applies = ({ state }: Standing) => state === "holds" || state === "check" || state === "shaken";
const line = (text: string) => text.replace(/\s+/g, " ").trim();

export type Material = { pieces: Standing[]; text: string; left: number };

/**
 * The closest first, then the other decisions, then all the rest while there is room. Search goes by words, and who asks
 * what something costs doesn't find "Prices are in cents".
 */
export async function gather(memory: Crosstie, question: string): Promise<Material> {
	const [asked, near, all] = await Promise.all([
		memory.ask(question),
		memory.recall({ query: question, budget: 5000 }),
		memory.standing(),
	]);
	const byId = new Map(all.map((one) => [one.piece.id, one]));
	const wide = all.filter((one) => one.piece.scope === "project");
	const candidates = [...asked.found, ...asked.questions, ...asked.differs, ...near.pieces, ...wide, ...all];
	const chosen = new Map<Id, Standing>();
	for (const { piece } of candidates) {
		const now = byId.get(piece.id);
		if (now && applies(now)) chosen.set(piece.id, now);
	}
	const list = [...chosen.values()];
	const number = new Map(list.map((one, i) => [one.piece.id, i + 1]));
	const pieces: Standing[] = [];
	const written: string[] = [];
	let spent = 0;
	for (const one of list) {
		const text = write(one, number, byId);
		if (spent + text.length > ROOM) break;
		spent += text.length;
		pieces.push(one);
		written.push(text);
	}
	return { pieces, text: written.join("\n\n"), left: list.length - pieces.length };
}

function write({ piece, state, because }: Standing, number: Map<Id, number>, all: Map<Id, Standing>): string {
	const { by } = piece;
	const about = [
		piece.kind === "failed" ? "tried, didn't work" : piece.kind,
		piece.slot && `subject ${piece.slot}`,
		piece.scope ? "" : "about the code",
		`${piece.on.slice(0, 10)}, ${by.trust === "outside" ? "quoted from outside the project" : by.trust === "person" ? "from a person" : "from an agent"}`,
	];
	const rests = piece.from.flatMap((id) => number.get(id) ?? []).map((n) => `[${n}]`);
	const earlier = (piece.replaces ?? []).flatMap((id) => all.get(id)?.piece ?? []);
	return [
		`[${number.get(piece.id)}] (${about.filter(Boolean).join("; ")}) ${line(piece.claim)}`,
		state !== "holds" && `  In doubt: ${line(because ?? "something it rests on has changed.")}`,
		piece.why && `  Why: ${line(piece.why)}`,
		...(piece.against ?? []).map((item) => `  Turned down: ${line(item)}`),
		...earlier.map((old) => `  Before that, from ${old.on.slice(0, 10)}: ${line(old.claim)}`),
		rests.length > 0 && `  Rests on ${rests.join(", ")}`,
	]
		.filter(Boolean)
		.join("\n");
}
