import { z } from "zod";
import { type Considered, Kind, Mode } from "./llm.ts";

/** What a person thought of an answer. `none` takes a thumb back; `retry` is "try again with another model". */
export const Signal = z.enum(["up", "down", "none", "retry"]);
export type Signal = z.infer<typeof Signal>;

export const Feedback = z.object({ ledger: z.number().int().positive(), signal: Signal });

/** Who asks, so that their own mode, limits and rules count. Left out: Chat. */
export const Asker = z.object({ type: z.enum(["project", "app"]), id: z.string() });
export type Asker = z.infer<typeof Asker>;

/** "What would you pick for this?" Nothing is sent to any model. */
export const Preview = z.object({
	text: z.string().max(200_000),
	model: z.string().default("auto"),
	mode: Mode.optional(),
	for: Asker.optional(),
	private: z.boolean().optional(),
	images: z.boolean().optional(),
	tools: z.boolean().optional(),
});
export type Preview = z.input<typeof Preview>;
export type Previewed = {
	kind: Kind;
	because?: string;
	mode: Mode;
	/** Null when nothing can take it. `why` then says so. */
	chosen: string | null;
	why: string;
	considered: Considered[];
	names: Record<string, string>;
};

/** "This was code." About an answer in Chat, or a text that was tried out. */
export const Correct = z.union([
	z.object({ ledger: z.number().int().positive(), kind: Kind }).strict(),
	z.object({ text: z.string().trim().min(1).max(200_000), kind: Kind }).strict(),
]);
export type Correction = {
	id: number;
	kind: Kind /** How it began, in small letters. */;
	ask: string;
	at: string;
};

export const Pick = z.object({ model: z.string().max(300).nullable() });

/** What goes where now. */
export type Routing = {
	/** `pick` is the person's own choice. `now` is where a usual request of this kind would go, or null. */
	kinds: { kind: Kind; pick: string | null; now: string | null; why: string }[];
	/** Every model named in it, and all that could be chosen. */
	names: Record<string, string>;
	models: { id: string; name: string; tools: boolean }[];
	mode: Mode;
	projects: { id: string; name: string; mode: Mode | null }[];
	apps: { id: string; name: string; mode: Mode | null; private: boolean }[];
	corrections: Correction[];
};
