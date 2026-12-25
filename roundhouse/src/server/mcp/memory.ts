// Crosstie's own tools for a program outside the hub, with the project to say. It writes as an agent, under its name.
import { type CallToolResult, fromJsonSchema } from "@modelcontextprotocol/server";
import type { By, Crosstie } from "crosstie";
import { type Tool, tools } from "crosstie/tools";
import { Refused } from "../board/store.ts";
import type { Caller } from "../gateway/keys.ts";
import type { Hub } from "../hub.ts";
import { memoryOf } from "../memory/memories.ts";
import { projectOf } from "./tasks.ts";

type Args = Record<string, unknown> & { project?: string };
const reads = new Set(["ask", "recall", "since", "show"]);

/** The tool as it is offered here: with a project, and without `proof`. */
function offered({ schema }: Tool) {
	const { proof: _, ...properties } = schema.properties as Record<string, object>;
	return fromJsonSchema<Args>({
		...schema,
		type: "object",
		properties: {
			project: { type: "string", description: "Name or folder. Can be left out when there is only one." },
			...properties,
		},
	});
}

export function memoryTools(hub: Hub, caller: Caller) {
	const by: By = { agent: caller.name, run: `app-${caller.id}`, trust: "agent" };
	// To describe the tools no memory has to be open: only running one touches it.
	return tools(null as unknown as Crosstie, by).map((tool) => ({
		// Beside tasks, "show" alone doesn't say what.
		name: tool.name === "show" ? "show_piece" : tool.name,
		description: tool.description,
		input: offered(tool),
		reads: reads.has(tool.name),
		async run({ project, ...args }: Args): Promise<CallToolResult> {
			// A proof is a command that the hub runs later, for others. Agents on the board may leave one, an app may not.
			if ("proof" in args) throw new Refused("An app can't leave a command to run. Leave out proof.");
			const memory = await memoryOf(hub, projectOf(hub, project));
			const { text, error } = await tools(memory, by)
				.find(({ name }) => name === tool.name)!
				.run(args);
			return { content: [{ type: "text", text }], isError: !!error };
		},
	}));
}
