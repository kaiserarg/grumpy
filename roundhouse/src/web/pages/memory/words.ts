import type { Id, Kind, Piece, Stand, Stands, State, Tie } from "../../../shared/memory.ts";

/** In the order a person cares about them. */
export const states: State[] = [
	"check",
	"shaken",
	"holds",
	"refuted",
	"undone",
	"replaced",
	"elsewhere",
	"withdrawn",
];
export const stateWords: Record<State, string> = {
	check: "To check",
	shaken: "Shaken",
	holds: "Holds",
	refuted: "False",
	undone: "Undone",
	replaced: "Replaced",
	elsewhere: "Not here",
	withdrawn: "Taken back",
};
/** After a number. */
export const plural: Record<State, string> = {
	check: "to check",
	shaken: "shaken",
	holds: "hold",
	refuted: "false",
	undone: "undone",
	replaced: "replaced",
	elsewhere: "not here",
	withdrawn: "taken back",
};
export const stateMeans: Record<State, string> = {
	check: "The code it describes has changed since.",
	shaken: "Something it rests on no longer holds.",
	holds: "True on this commit, as far as anyone knows.",
	refuted: "Someone showed that it is false.",
	undone: "The commit that taught us this was reverted.",
	replaced: "A newer piece took its place.",
	elsewhere: "Learned later, or on another branch.",
	withdrawn: "Struck from the record.",
};
export const applies = (state: State) => state === "holds" || state === "check" || state === "shaken";

export const kindWords: Record<Kind, string> = {
	fact: "Fact",
	decision: "Decision",
	rule: "Rule",
	failed: "Didn't work",
	question: "Question",
	howto: "How to",
};

export const nowhere: Stand = { state: "elsewhere" };
export const standOf = (stands: Stands | undefined, id: Id) => stands?.[id] ?? nowhere;

export const tieName = (tie: Pick<Tie, "path" | "symbol" | "lines">) =>
	tie.symbol ? `${tie.path}#${tie.symbol}` : tie.lines ? `${tie.path}:${tie.lines.join("-")}` : tie.path;

export const byWhom = ({ by }: Pick<Piece, "by">) =>
	by.trust === "outside" ? `${by.agent}, from outside` : by.agent;

/** Every word is in what it says or in what it is about. */
export function fits(piece: Piece, text: string): boolean {
	const said = [piece.claim, piece.why, piece.slot, piece.value, byWhom(piece), ...piece.ties.map(tieName)]
		.join(" ")
		.toLowerCase();
	return text
		.toLowerCase()
		.split(/\s+/)
		.every((word) => said.includes(word));
}

export type Change = { id: Id; now: State; before: State };
/** What a commit did to a piece: "Learned", "Undone", "Back". */
export function changeWord({ now, before }: Pick<Change, "now" | "before">): string {
	if (now !== "holds") return stateWords[now];
	return before === "elsewhere" ? "Learned" : before === "undone" ? "Back" : "Holds again";
}
/** What a step from one commit to the next did, in words: "2 learned, 1 to check". */
export function stepWords(changes: Change[]): string {
	const counts = new Map<string, number>();
	for (const change of changes) {
		const word = changeWord(change).toLowerCase();
		counts.set(word, (counts.get(word) ?? 0) + 1);
	}
	return [...counts].map(([word, n]) => `${n} ${word}`).join(", ");
}
/** What needs a look comes first. */
export function changesBetween(before: Stands, now: Stands): Change[] {
	return Object.keys(now)
		.flatMap((id) => {
			const [was, is] = [standOf(before, id).state, now[id]!.state];
			return was === is ? [] : [{ id, before: was, now: is }];
		})
		.sort((a, b) => states.indexOf(a.now) - states.indexOf(b.now));
}
