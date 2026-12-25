import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/** The version that agents of today speak, and the way older ones start. */
export type Speaks = "2026-07-28" | "older";

/** An AI agent's side of it: the official MCP client, with nothing but the address and its token. */
export async function connectAgent(url: string, token: string, speaks: Speaks = "2026-07-28") {
	const client = new Client(
		{ name: "path-test", version: "1.0.0" },
		{ versionNegotiation: { mode: speaks === "older" ? "legacy" : { pin: speaks } } },
	);
	await client.connect(
		new StreamableHTTPClientTransport(new URL("/mcp", url), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	/** Calls a tool, and returns all the text the agent would read. */
	const call = async (name: string, input: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: input });
		const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
		return { text, data: result.structuredContent, isError: result.isError === true };
	};
	const tools = async () => (await client.listTools()).tools.map(({ name }) => name);
	return { call, tools, close: () => client.close() };
}
