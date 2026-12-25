import { randomBytes } from "node:crypto";
import { CLIENT_INFO_META_KEY } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { serverOf } from "./server.ts";
import { INSTRUCTIONS, PRODUCT_INSTRUCTIONS, tools } from "./tools.ts";
import type { By, Crosstie } from "./types.ts";

/** Serves the memory over stdin and stdout until the client closes them. */
export function serve(crosstie: Crosstie, signed: Partial<By>): Promise<void> {
	// One process is one session, so one run, unless whoever started us has a run of their own.
	const by: By = {
		agent: "mcp",
		trust: "agent",
		role: "coding",
		run: `mcp-${randomBytes(6).toString("hex")}`,
		...signed,
	};
	return new Promise((resolve) => {
		serveStdio(
			() =>
				serverOf(
					tools(crosstie, by),
					by.role === "product" ? PRODUCT_INSTRUCTIONS : INSTRUCTIONS,
					(context, server) => {
						// "claude-code", "codex": who asks is only known once they are connected.
						// Since the 2026-07-28 protocol it comes with each request, before that with the handshake.
						const envelope = context.mcpReq.envelope as Record<string, { name?: string }> | undefined;
						const client = envelope?.[CLIENT_INFO_META_KEY] ?? server.server.getClientVersion();
						by.agent = signed.agent ?? client?.name ?? by.agent;
					},
				),
			{ onerror: (error) => console.error(`crosstie: ${error.message}`) },
		);
		process.stdin.once("end", resolve);
		process.stdin.once("close", resolve);
	});
}
