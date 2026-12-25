import type { Id, Kind, Piece, Stand, Stands, State, Tie } from "../../../shared/memory.ts";
import type { State as Lamp } from "../../ui/index.tsx";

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
export const lamps: Record<State, Lamp> = {
	check: "look",
	shaken: "look",
	holds: "go",
	refuted: "halt",
	undone: "idle",
	replaced: "idle",
	elsewhere: "idle",
	withdrawn: "idle",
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

/** What a step from one commit to the next did, in words: "2 learned, 1 to check". */
export function stepWords(changes: { now: State; before: State }[]): string {
	const counts = new Map<string, number>();
	for (const { now, before } of changes) {
		const word =
			now === "holds"
				? before === "elsewhere"
					? "learned"
					: before === "undone"
						? "back"
						: "holds again"
				: stateWords[now].toLowerCase();
		counts.set(word, (counts.get(word) ?? 0) + 1);
	}
	return [...counts].map(([word, n]) => `${n} ${word}`).join(", ");
}
export function changesBetween(before: Stands, now: Stands) {
	return Object.keys(now).flatMap((id) => {
		const [was, is] = [standOf(before, id).state, now[id]!.state];
		return was === is ? [] : [{ id, before: was, now: is }];
	});
}
