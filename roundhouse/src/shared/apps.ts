// Other programs that use the hub, each with a key of its own.
import { z } from "zod";
import { Mode } from "./llm.ts";
import { Span } from "./quota.ts";

const Limit = z.object({
	amount: z.number().positive("Give an amount above zero.").max(1_000_000),
	span: Span,
});
export const NewApp = z
	.object({
		name: z.string().trim().min(1, "Give it a name.").max(60),
		/** Null: whatever mode the hub is in. */
		mode: Mode.nullable().default(null),
		/** Only models on this machine, whatever the program asks for. */
		private: z.boolean().default(false),
		/** May read the board, add ideas to it and use the memory of projects, over /mcp. */
		projects: z.boolean().default(false),
		/** Dollars it may spend. Null: no limit of its own. */
		limit: Limit.nullable().default(null),
	})
	.strict();
export type NewApp = z.input<typeof NewApp>;

export const AppChange = z
	.object({
		name: z.string().trim().min(1, "Give it a name.").max(60),
		mode: Mode.nullable(),
		private: z.boolean(),
		projects: z.boolean(),
		limit: Limit.nullable(),
	})
	.partial()
	.strict();
export type AppChange = z.infer<typeof AppChange>;

export type App = {
	id: string;
	name: string;
	/** The end of its key, to tell keys apart. */
	hint: string;
	mode: Mode | null;
	private: boolean;
	projects: boolean;
	limit: (z.infer<typeof Limit> & { used: number }) | null;
	createdAt: string;
	usedAt: string | null;
};
