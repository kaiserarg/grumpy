import { z } from "zod";

/** What a browser sends when a page crashes. Longer texts are cut rather than refused. */
export const problemInput = z.object({
	place: z.string().max(2000),
	message: z.string().max(20_000),
	stack: z.string().max(100_000),
});
export type ProblemInput = z.input<typeof problemInput>;
