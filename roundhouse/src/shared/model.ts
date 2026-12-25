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
	/** What the whole request costs once its prompt is over that many tokens. The highest one passed counts. */
	longPrice: z
		.array(
			z.object({
				over: z.number().int(),
				input: z.number().nullable(),
				output: z.number().nullable(),
				cacheRead: z.number().nullable(),
				cacheWrite: z.number().nullable(),
			}),
		)
		.optional(),
	/** 1 small and fast, 2 middle, 3 the most capable. The router's starting guess. */
	tier: z.number().int().min(1).max(3),
	local: z.boolean(),
	enabled: z.boolean(),
	/** True once a person corrected a field, so a catalog update leaves it alone. */
	edited: z.boolean(),
});
export type Model = z.infer<typeof Model>;

/** What the ledger and the thumbs say about a model. */
export type ModelWork = {
	answers: number;
	/** Until the first word, and tokens per second after it: the middle of all answers. Null when unknown. */
	firstMs: number | null;
	perSecond: number | null;
	up: number;
	down: number;
};

const dollars = z.number().min(0).max(10_000).nullable();
/** What a person can change about a model. Only the fields that are sent change. */
export const ModelEdits = z
	.object({
		enabled: z.boolean(),
		label: z.string().trim().min(1).max(100),
		context: z.number().int().min(256).max(100_000_000),
		maxOutput: z.number().int().min(1).max(100_000_000).nullable(),
		images: z.boolean(),
		tools: z.boolean(),
		thinking: z.boolean(),
		tier: z.number().int().min(1).max(3),
		price: z.object({ input: dollars, output: dollars, cacheRead: dollars, cacheWrite: dollars }).partial(),
	})
	.partial()
	.strict();
export type ModelEdits = z.infer<typeof ModelEdits>;

export const NewProvider = z.object({
	name: z.string().trim().min(1).max(60),
	baseUrl: z.string().trim().min(1).max(500),
	key: z.string().max(1000).optional(),
});
export type NewProvider = z.infer<typeof NewProvider>;

/** A key typed in, or the name of the environment variable that has it. */
export const NewKey = z.union([
	z.object({ key: z.string().trim().min(1).max(1000) }).strict(),
	z.object({ variable: z.string() }).strict(),
]);
export type NewKey = z.infer<typeof NewKey>;

/** The providers every hub starts with. */
export const knownProviders = [
	{
		id: "anthropic",
		name: "Anthropic",
		protocol: "anthropic",
		baseUrl: "https://api.anthropic.com",
		keyPage: "https://platform.claude.com/settings/keys",
		variables: ["ANTHROPIC_API_KEY"],
	},
	{
		id: "openai",
		name: "OpenAI",
		protocol: "openai",
		baseUrl: "https://api.openai.com/v1",
		keyPage: "https://platform.openai.com/api-keys",
		variables: ["OPENAI_API_KEY"],
	},
	{
		id: "google",
		name: "Google Gemini",
		protocol: "openai",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		keyPage: "https://aistudio.google.com/apikey",
		variables: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
	},
	{
		id: "openrouter",
		name: "OpenRouter",
		protocol: "openai",
		baseUrl: "https://openrouter.ai/api/v1",
		keyPage: "https://openrouter.ai/settings/keys",
		variables: ["OPENROUTER_API_KEY"],
	},
] as const;
