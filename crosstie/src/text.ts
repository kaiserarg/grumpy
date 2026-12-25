import type { Kind, Piece, RememberInput } from "./types.ts";

export const CLAIM_MAX = 240;
export const WHY_MAX = 2000;

/** One line, no control characters, so a claim can't forge a second line where an agent reads it. */
export function oneLine(text: string): string {
	// Direction overrides and zero-width characters can make text read differently from what it says.
	return text
		.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
		.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
		.trim();
}

/** About how many tokens a model counts: four plain characters each, one for anything beyond ASCII. */
export function tokensIn(text: string): number {
	let wide = 0;
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) wide++;
	return Math.ceil((text.length - wide) / 4 + wide);
}

/** The same sentence, whatever its case, quotes, spacing and final period. */
export function normal(text: string): string {
	return oneLine(text.normalize("NFKC"))
		.toLowerCase()
		.replace(/[`"'“”‘’*]/g, "")
		.replace(/[.!;:,]+(?=\s|$)/g, "");
}

const NOISE = new Set(
	"a an the is are was were be been being am do does did to of in on for and that which with by at as it its this these those we our you your they their there so then must should shall always will would can has have had also just please all".split(
		" ",
	),
);
const SAME: Record<string, string> = {
	no: "not",
	never: "not",
	cannot: "not",
	cant: "not",
	dont: "not",
	doesnt: "not",
	didnt: "not",
	isnt: "not",
	arent: "not",
	wont: "not",
	mustnt: "not",
	shouldnt: "not",
	without: "not",
	avoid: "not",
	using: "use",
	used: "use",
	uses: "use",
	db: "database",
	repo: "repository",
	config: "configuration",
	dir: "directory",
	folder: "directory",
};
/** Words that change what a sentence says when they come or go. */
const TURNS = new Set(
	"not unless except only if when until before after off from outside less more least most minimum maximum optional required disabled enabled".split(
		" ",
	),
);

function stem(word: string): string {
	if (word.length <= 3 || !/^[a-z]+$/.test(word)) return word;
	let s = word.endsWith("ss") ? word : word.replace(/(?<=o|x|z|ss|sh|ch)es$|s$/, "");
	if (s.length > 4) s = s.replace(/(?:ing|ed|e)$/, "").replace(/([bdgmnprt])\1$/, "$1");
	return s;
}

/** The words that carry the meaning, in order. */
export function words(text: string): string[] {
	const out: string[] = [];
	for (const raw of normal(text).match(/[\p{L}\p{N}_$]+(?:[./:#-]+[\p{L}\p{N}_$]+)*/gu) ?? []) {
		const word = SAME[raw] ?? raw;
		if (!NOISE.has(word)) out.push(TURNS.has(word) ? word : stem(word));
	}
	return out;
}
const turns = (word: string) => TURNS.has(word) || /\d/.test(word);

/** What two word lists share in order, and what each has beyond that. */
function compare(a: string[], b: string[]) {
	const width = b.length + 1;
	const best = new Uint16Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			best[i * width + j] =
				a[i] === b[j]
					? best[(i + 1) * width + j + 1]! + 1
					: Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
	const onlyA: number[] = [];
	const onlyB: number[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			i++;
			j++;
		} else if (j >= b.length || (i < a.length && best[(i + 1) * width + j]! >= best[i * width + j + 1]!))
			onlyA.push(i++);
		else onlyB.push(j++);
	}
	return { shared: best[0]!, onlyA, onlyB };
}

export type Said = { normal: string; words: string[]; kind: Kind; paths: Set<string>; slot?: string };
export const said = (piece: Pick<Piece, "claim" | "kind" | "slot"> & { ties: { path: string }[] }): Said => ({
	normal: normal(piece.claim),
	words: words(piece.claim),
	kind: piece.kind,
	paths: new Set(piece.ties.map((tie) => tie.path)),
	slot: piece.slot,
});

// "Using jsdom" as a failure and as a how-to are opposites, and a question claims nothing.
const voice = (kind: Kind) => (kind === "failed" || kind === "question" ? kind : "says");
const meet = (a: Said, b: Said) => [...a.paths].some((path) => b.paths.has(path));
const apart = (a: Said, b: Said) => a.paths.size > 0 && b.paths.size > 0 && !meet(a, b);

/**
 * Whether `fresh` says nothing that `old` doesn't. Losing something new is worse than keeping something twice, so
 * any word that `old` lacks makes it new, and so does a missing "not", number or condition.
 */
export function repeats(fresh: Said, old: Said): boolean {
	if (voice(fresh.kind) !== voice(old.kind)) return false;
	if (fresh.slot && old.slot && fresh.slot !== old.slot) return false;
	// "The timeout is 30 seconds" about two files is two facts.
	if (apart(fresh, old)) return false;
	if (fresh.normal === old.normal) return true;
	if (fresh.words.length < 3 || fresh.words.length / old.words.length < 0.75) return false;
	const { onlyA, onlyB } = compare(fresh.words, old.words);
	return onlyA.length === 0 && !onlyB.some((i) => turns(old.words[i]!));
}

/** Whether the two are probably about the same thing and can't both be true. A hint for the writer, not a verdict. */
export function clashes(fresh: Said, old: Said): boolean {
	if (fresh.kind === "question" || old.kind === "question") return false;
	if (fresh.slot && fresh.slot === old.slot) return true;
	if (apart(fresh, old)) return false;
	const a = fresh.words;
	const b = old.words;
	const { shared, onlyA, onlyB } = compare(a, b);
	if (shared < 2) return false;
	const plainA = a.filter((w) => !turns(w)).length;
	const plainB = b.filter((w) => !turns(w)).length;
	const extraA = onlyA.filter((i) => !turns(a[i]!));
	const extraB = onlyB.filter((i) => !turns(b[i]!));
	const alike = (plainA + plainB - extraA.length - extraB.length) / Math.max(1, plainA + plainB);
	const near = meet(fresh, old) ? 0.6 : 0.7;
	const denies = (list: string[]) => list.filter((w) => w === "not").length % 2;
	const flipped = denies(a) !== denies(b);
	if (voice(fresh.kind) !== voice(old.kind)) return alike >= near && !flipped;
	if (alike >= near) {
		if (flipped) return true;
		const numbers = (list: string[], at: number[]) => at.some((i) => /\d/.test(list[i]!));
		if (numbers(a, onlyA) && numbers(b, onlyB)) return true;
	}
	// "Sessions live in Redis", "Sessions live in Postgres": all the same but the last word.
	return (
		onlyA.length === 1 &&
		onlyB.length === 1 &&
		onlyA[0] === a.length - 1 &&
		onlyB[0] === b.length - 1 &&
		shared >= 2
	);
}

const POINTS_AT_CODE =
	/\b(?:this|that|the above|the current) (?:file|function|method|class|module|component|script|test|line|code|constant|variable|type|helper|folder|directory)\b/i;
const POINTS_AT_TALK =
	/\b(?:as (?:mentioned|discussed|said|described|noted|explained|requested)|(?:mentioned|described|shown|listed) (?:above|below|earlier)|see (?:above|below)|the (?:above|previous|latter|former) (?:change|fix|error|issue|problem|message|step)|(?:this|that) (?:change|fix|error|issue|problem|bug|approach|task|session|conversation|commit|branch|pr|pull request)|the user(?:'s)? (?:just )?(?:asked|said|wants|request)|yesterday|today|tomorrow|just now|last (?:week|night|time))\b/i;
const OPENS_WITH_POINTER =
	/^(?:it|its|it's|they|they're|their|he|she|this|that|these|those|here|same)\b(?! (?:repo|repository|project|codebase|app|package|library)\b)/i;
// Kept short on purpose: the shapes of keys that are common and can't be anything else.
const SECRET =
	/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abposr]-[\w-]{10,}|AIza[\w-]{30,}|hf_[A-Za-z]{30,})/;

/** Why this can't be kept as it is, with how to fix it, or null. */
export function problem(input: RememberInput): string | null {
	const claim = oneLine(input.claim);
	const tied = (input.ties?.length ?? 0) > 0;
	if (!claim) return "The claim is empty. Write one sentence that says what is true.";
	if (claim.length > CLAIM_MAX)
		return `The claim is ${claim.length} characters and the limit is ${CLAIM_MAX}. Put the one thing that is true in the claim and the rest in \`why\`, or split it into several pieces.`;
	if ((input.why?.length ?? 0) > WHY_MAX)
		return `\`why\` is ${input.why!.length} characters and the limit is ${WHY_MAX}. Keep the reason and leave out the story.`;
	for (const text of [
		input.claim,
		input.why,
		input.value,
		input.proof,
		...(input.against ?? []),
		...(input.sources ?? []),
	])
		if (text && SECRET.test(text))
			return "This looks like it has a key or password in it. Everyone on the project can read this: say where the secret is kept, not what it is.";
	if (claim.split(" ").length < 3)
		return `"${claim}" is too short to mean anything later. Write a whole sentence: what, and what about it.`;
	const pointer = claim.match(OPENS_WITH_POINTER) ?? claim.match(POINTS_AT_CODE);
	if (pointer && !tied)
		return `Nobody will know what "${pointer[0]}" is later. Name it in the claim, or tie the piece to the code it is about (ties: ["src/file.ts#name"]).`;
	const talk = claim.match(POINTS_AT_TALK);
	if (talk)
		return `"${talk[0]}" only makes sense in the conversation it was written in. Name the thing itself, so the sentence is true for someone who wasn't there.`;
	if (input.slot && !/^[\w$@/-]+(?:\.[\w$@/-]+)*$/.test(input.slot))
		return `The subject "${oneLine(input.slot).slice(0, 60)}" should be a dotted name, like pricing.free-tier.`;
	const settles = input.kind === "decision" || input.kind === "question";
	if (input.slot && !input.value?.trim() && !settles)
		return `The slot ${input.slot} needs a value: what is it now? For example slot "server.port", value "8787".`;
	if (input.value && !input.slot)
		return "A value needs a slot: the dotted name of the thing that has this value.";
	return null;
}
