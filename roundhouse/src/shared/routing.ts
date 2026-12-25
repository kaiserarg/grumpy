import { z } from "zod";
import { Mode } from "./llm.ts";

/** What a person thought of an answer. `none` takes a thumb back; `retry` is "try again with another model". */
export const Signal = z.enum(["up", "down", "none", "retry"]);
export type Signal = z.infer<typeof Signal>;

export const Feedback = z.object({ ledger: z.number().int().positive(), signal: Signal });

/** "What would you pick for this?" Nothing is sent to any model. */
export const Preview = z.object({
	text: z.string().max(200_000),
	model: z.string().default("auto"),
	mode: Mode.optional(),
	private: z.boolean().optional(),
	images: z.boolean().optional(),
	tools: z.boolean().optional(),
});
export type Preview = z.input<typeof Preview>;
