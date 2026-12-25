import type { Event, Id, Piece, State, TiedCode } from "crosstie";
import { z } from "zod";

export type { Event, Id, Kind, Piece, State, Tie } from "crosstie";

export type MemoryProject = { id: string; name: string; path: string };
/** `here` is false when the project's folder was moved or deleted. */
export type ListedProject = MemoryProject & {
	here: boolean;
	/** Something was learned about it. */
	known: boolean;
};
export type Commit = { id: string; subject: string; on: string };
/** The recent commits of a branch, oldest first: the stops of the slider. */
export type Line = {
	/** Branches, the one that was worked on last first. */
	branches: string[];
	/** The branch the project's folder is on. Null: on no branch. */
	current: string | null;
	branch: string | null;
	commits: Commit[];
	/** There are older ones. */
	more: boolean;
};
export type Stand = { state: State; because?: string; pieces?: Id[]; confirmed?: string };
/** How every piece stands, at a commit or in the folder as it is now. */
export type Stands = Record<Id, Stand>;
export type Code = TiedCode;
export type PieceDetail = {
	piece: Piece;
	code: Code[];
	/** What was said about it since: confirmed, refuted, withdrawn, replaced. */
	history: Exclude<Event, { t: "seen" | "landed" }>[];
	/** Runs that were shown it. */
	seen: number;
};
export type Falls = { taken: Id[]; falls: Id[] };
export type Proof = { result: "confirmed" | "refuted" | "error"; output: string };

const reason = z.string().trim().min(1, "Say why.").max(2000);
export const NewPiece = z.object({
	kind: z.enum(["fact", "decision", "rule", "failed", "question", "howto"]),
	claim: z.string().trim().min(1, "Say what is true, in one sentence.").max(240),
	why: z.string().trim().max(2000).optional(),
	/** "src/a.ts", "src/a.ts#name" or "src/a.ts:10-20" */
	ties: z.array(z.string().trim().min(1).max(1000)).max(20).default([]),
	replaces: z.array(z.string().max(40)).max(20).default([]),
	proof: z.string().trim().max(2000).optional(),
});
export type NewPiece = z.input<typeof NewPiece>;
export const Refusal = z.object({ reason });
export const Withdrawal = z.union([
	z.object({ piece: z.string().max(40), reason }),
	z.object({ run: z.string().min(1).max(200), reason }),
]);
export type Withdrawal = z.infer<typeof Withdrawal>;
