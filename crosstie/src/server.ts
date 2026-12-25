// The tools as an MCP server, for whichever way it is reached.

import { fromJsonSchema, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import type { Tool } from "./tools.ts";

/** `before` hears of each call before it is done, and who made it. */
export function serverOf(
	tools: Tool[],
	instructions: string,
	before?: (context: ServerContext, server: McpServer) => void,
): McpServer {
	const server = new McpServer({ name: "crosstie", title: "Crosstie", version: "0.2.0" }, { instructions });
	for (const tool of tools) {
		server.registerTool(
			tool.name,
			{
				description: tool.description,
				inputSchema: fromJsonSchema(tool.schema),
				annotations: {
					readOnlyHint: tool.does === "reads",
					destructiveHint: tool.does === "deletes",
					openWorldHint: false,
				},
			},
			async (args, context) => {
				before?.(context, server);
				const { text, error } = await tool.run(args);
				return { content: [{ type: "text" as const, text }], ...(error && { isError: true }) };
			},
		);
	}
	return server;
}
