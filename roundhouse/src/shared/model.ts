import { z } from "zod";

export const Protocol = z.enum(["anthropic", "openai"]);

export const Provider = z.object({
	id: z.string(),
	name: z.string(),
	protocol: Protocol,
	baseUrl: z.string(),
	/** Local ones never leave this machine. */
	local: z.boolean(),
	/** Whether a key is stored. The key itself never comes back. */
	hasKey: z.boolean(),
	needsKey: z.boolean(),
	enabled: z.boolean(),
	health: z.enum(["unknown", "ok", "down", "bad_key"]),
	healthNote: z.string().nullable(),
	checkedAt: z.string().nullable(),
});
export type Provider = z.infer<typeof Provider>;

export const Model = z.object({
	/** provider/name, such as "anthropic/claude-opus-5-6". */
	id: z.string(),
	provider: z.string(),
	/** What the provider calls it. */
	name: z.string(),
	label: z.string(),
	context: z.number().int(),
	maxOutput: z.number().int().nullable(),
	images: z.boolean(),
	tools: z.boolean(),
	thinking: z.boolean(),
	/** Dollars per million tokens. Null when unknown; 0 for local. */
	price: z.object({
		input: z.number().nullable(),
		output: z.number().nullable(),
		cacheRead: z.number().nullable(),
		cacheWrite: z.number().nullable(),
	}),
	/** 1 small and fast, 2 middle, 3 the most capable. The router's starting guess. */
	tier: z.number().int().min(1).max(3),
	local: z.boolean(),
	enabled: z.boolean(),
	/** True once a person corrected a field, so a catalog update leaves it alone. */
	edited: z.boolean(),
});
export type Model = z.infer<typeof Model>;
