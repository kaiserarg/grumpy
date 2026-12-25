// On its own, without zod: the page uses it, and zod tries `new Function`, which the page's rules report as an error.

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
