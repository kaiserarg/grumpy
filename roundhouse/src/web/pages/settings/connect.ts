// How to point each program at the hub. Taken from each one's own docs.
export type Step = { say: string; code: string };
export type Tool = { id: string; label: string; steps: (url: string, key: string) => Step[]; note?: string };

export const tools: Tool[] = [
	{
		id: "claude-code",
		label: "Claude Code",
		steps: (url, key) => [
			{
				say: "Set these where you start it, or under “env” in ~/.claude/settings.json.",
				code: [
					`export ANTHROPIC_BASE_URL=${url}`,
					`export ANTHROPIC_AUTH_TOKEN=${key}`,
					"export ANTHROPIC_MODEL=auto",
					"export ANTHROPIC_DEFAULT_OPUS_MODEL=auto:best",
					"export ANTHROPIC_DEFAULT_SONNET_MODEL=auto",
					"export ANTHROPIC_DEFAULT_HAIKU_MODEL=auto:thrifty",
					"export CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000",
				].join("\n"),
			},
			{ say: "Then start it.", code: "claude" },
		],
		note: "To use Claude itself through the hub, leave out the lines with MODEL. Its requests then reach Anthropic unchanged, with your key from the Models page. Web search only works that way.",
	},
	{
		id: "codex",
		label: "Codex",
		steps: (url, key) => [
			{
				say: "Add this to ~/.codex/config.toml. The first two lines go at the very top.",
				code: [
					'model = "auto"',
					'model_provider = "roundhouse"',
					"",
					"[model_providers.roundhouse]",
					'name = "Roundhouse"',
					`base_url = "${url}/v1"`,
					'env_key = "ROUNDHOUSE_KEY"',
				].join("\n"),
			},
			{ say: "Then start it with the key.", code: `export ROUNDHOUSE_KEY=${key}\ncodex` },
		],
	},
	{
		id: "aider",
		label: "aider",
		steps: (url, key) => [
			{
				say: "Set these, then start it.",
				code: `export OPENAI_API_BASE=${url}/v1\nexport OPENAI_API_KEY=${key}\naider --model openai/auto`,
			},
		],
	},
	{
		id: "continue",
		label: "Continue",
		steps: (url, key) => [
			{
				say: "Add this to “models” in its config.yaml.",
				code: [
					"models:",
					"  - name: Roundhouse",
					"    provider: openai",
					"    model: auto",
					`    apiBase: ${url}/v1`,
					`    apiKey: ${key}`,
				].join("\n"),
			},
		],
	},
	{
		id: "openai",
		label: "OpenAI’s package",
		steps: (url, key) => [
			{
				say: "In Python. In JavaScript the options are called baseURL and apiKey.",
				code: [
					"from openai import OpenAI",
					"",
					`client = OpenAI(base_url="${url}/v1", api_key="${key}")`,
					"answer = client.chat.completions.create(",
					'    model="auto",',
					'    messages=[{"role": "user", "content": "Hello"}],',
					")",
					"print(answer.choices[0].message.content)",
				].join("\n"),
			},
		],
	},
	{
		id: "anthropic",
		label: "Anthropic’s package",
		steps: (url, key) => [
			{
				say: "In Python. In JavaScript the options are called baseURL and authToken.",
				code: [
					"from anthropic import Anthropic",
					"",
					`client = Anthropic(base_url="${url}", auth_token="${key}")`,
					"answer = client.messages.create(",
					'    model="auto",',
					"    max_tokens=2000,",
					'    messages=[{"role": "user", "content": "Hello"}],',
					")",
					"print(answer.content[-1].text)",
				].join("\n"),
			},
		],
	},
	{
		id: "mcp",
		label: "The board and memory, over MCP",
		steps: (url, key) => [
			{
				say: "Turn on “The board and project memory” for the app above. Then, for Claude Code:",
				code: `claude mcp add --transport http --scope user roundhouse ${url}/mcp --header "Authorization: Bearer ${key}"`,
			},
			{
				say: "For Codex, add this to ~/.codex/config.toml, and set ROUNDHOUSE_KEY where you start it.",
				code: [
					"[mcp_servers.roundhouse]",
					`url = "${url}/mcp"`,
					'bearer_token_env_var = "ROUNDHOUSE_KEY"',
				].join("\n"),
			},
			{
				say: "For Cursor, add this to ~/.cursor/mcp.json.",
				code: JSON.stringify(
					{ mcpServers: { roundhouse: { url: `${url}/mcp`, headers: { Authorization: `Bearer ${key}` } } } },
					null,
					2,
				),
			},
		],
		note: "This adds tools to an agent. It doesn’t change which model the agent uses.",
	},
	{
		id: "other",
		label: "Something else",
		steps: (url, key) => [
			{
				say: "Address, for programs that speak OpenAI’s format. Without /v1 for Anthropic’s.",
				code: `${url}/v1`,
			},
			{ say: "Key", code: key },
			{
				say: "Or try it from a terminal.",
				code: [
					`curl ${url}/v1/chat/completions \\`,
					`  -H "Authorization: Bearer ${key}" \\`,
					'  -H "Content-Type: application/json" \\',
					`  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}]}'`,
				].join("\n"),
			},
		],
		note: "The program has to run on this machine. One that sends its requests through its maker’s own servers can’t reach the hub.",
	},
];
