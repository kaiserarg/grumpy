import { z } from "zod";
import type { ServerInfo } from "../../gate/messages";
import { KINDS, type Kind, type Operation, operationSchema } from "../../gate/operations";
import { ruleSentence } from "../../gate/sentences";
import { askable } from "../gate/ask";
import type { gateOf } from "../gate/stub";
import { describe, refuses, says, type ToolResult, untrusted } from "./answers";
import type { Agent } from "./tokens";

/** How long a call may wait. Agents give up on a tool after about a minute, some sooner. */
const WAIT = 20_000;

export type Asking = {
	db: D1Database;
	gate: ReturnType<typeof gateOf>;
	agent: Agent;
	/** The app's address, for links. */
	origin: string;
};

type Tool = {
	name: string;
	title: string;
	description: string;
	input: z.ZodObject;
	annotations: Record<string, boolean>;
	run: (input: Record<string, unknown>, asking: Asking) => Promise<ToolResult>;
};

const WAITS =
	"Usually waits for a person: then nothing changes until they approve, and you get an operation id for check_operation.";
const WHERE =
	'"where" is a list of conditions that must all hold, such as {"column":"status","is":"=","value":"late"}; "value" is a list for "in", and left out for "null" and "not null".';
const TABLE =
	'"table" is an object such as {"name":"orders"}, with "schema" when that isn\'t public.';
const VALUES = 'Write numbers that aren\'t whole as text, such as "12.50".';

/** One tool for each kind. Undo is left out: only a person can ask for it. */
const ABOUT: Record<Exclude<Kind, "undo">, string> = {
	"host.info": "Shows the server's system, memory, disks and load.",
	"host.processes": "Lists the processes on the server.",
	"file.list": "Lists a folder on the server. Give its full path.",
	"file.read":
		'Reads a part of a file. "offset" counts bytes from the start, or from the end when negative, so -20000 reads the end of a log.',
	"container.list": "Lists the containers on the server.",
	"container.inspect": "Shows a container's settings, without the values of its environment.",
	"container.logs": "Reads the last lines a container logged.",
	"database.schema": "Shows a database's tables and columns.",
	"database.read":
		"Runs one SELECT with a role that can only read. At most 500 rows and 10 seconds.",
	"file.write": `Writes a whole file: "content" replaces everything in it. To change a part, use file_edit. ${WAITS}`,
	"file.edit": `Changes part of a file: puts "replace" where the exact text "find" is. "find" must be there once, so give enough around it. Use this for files with hidden secrets, which stay as they are. ${WAITS}`,
	"file.delete": `Deletes a file. ${WAITS}`,
	"container.start": `Starts a stopped container. ${WAITS}`,
	"container.stop": `Stops a container. ${WAITS}`,
	"container.restart": `Restarts a container. This can't be undone. ${WAITS}`,
	"database.update": `Changes rows of one table: "set" gives the new values. ${TABLE} ${WHERE} ${VALUES} At most 1,000 rows. ${WAITS}`,
	"database.delete": `Deletes rows of one table. ${TABLE} ${WHERE} At most 1,000 rows. ${WAITS}`,
	"database.insert": `Adds rows to one table. ${TABLE} ${VALUES} At most 100 rows. ${WAITS}`,
};
const ADDS: Kind[] = ["container.start", "database.insert"];

const server = z.string().min(1).max(100).describe("The server's name or id, from list_servers");

const operationTools = operationSchema.options.flatMap((option): Tool[] => {
	const kind = option.shape.kind.value;
	if (kind === "undo") return [];
	const { label, changes } = KINDS[kind];
	const { kind: _, ...fields } = option.shape as z.ZodRawShape;
	return [
		{
			name: kind.replace(".", "_"),
			title: label,
			description: ABOUT[kind],
			// Strict, so that a misspelled field is an error and not a surprise.
			input: z.strictObject({ server, ...fields }),
			annotations: {
				readOnlyHint: !changes,
				destructiveHint: changes && !ADDS.includes(kind),
				idempotentHint: !changes,
				openWorldHint: false,
			},
			run: async ({ server: wanted, ...rest }, asking) => {
				const found = await findServer(asking, wanted as string);
				if ("problem" in found) return refuses(found.problem);
				const { gate, agent, db } = asking;
				const target = await askable(db, agent.workspaceId, found.id);
				if (!target) return refuses(NOT_READY);
				const { inPlan, ...known } = target;
				if (!inPlan) return refuses(OVER_PLAN);
				const asked = await gate.ask({
					...known,
					operation: { kind, ...rest } as Operation,
					asker: { id: agent.id, name: agent.name },
				});
				if (!asked.ok) return refuses(asked.error);
				return result(asking, asked.record.id, false);
			},
		},
	];
});

const LOOKING = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

const TOOLS: Tool[] = [
	{
		name: "list_servers",
		title: "List servers",
		description:
			"Lists the servers you may use, whether each is online, its databases and its rules. Start here.",
		input: z.strictObject({}),
		annotations: LOOKING,
		run: async (_, asking) => listServers(asking),
	},
	{
		name: "check_operation",
		title: "Check an operation",
		description:
			"Shows how an operation you asked for is going, and its result. Waits up to 20 seconds for a person or the server. Call it again if it is still waiting, but first tell the person what you are waiting for.",
		input: z.strictObject({
			operation: z.string().min(1).max(64).describe("The operation's id, from an earlier answer"),
		}),
		annotations: LOOKING,
		run: ({ operation }, asking) => result(asking, operation as string, true),
	},
	...operationTools,
];

/** `settled`: wait for the person too, and not only for the server's first answer. */
async function result({ gate, agent, origin }: Asking, id: string, settled: boolean) {
	const record = await gate.wait(id, WAIT, { askerId: agent.id, take: true, settled });
	if (!record) return refuses("There is no such operation among the ones you asked for.");
	return describe(record, `${origin}/w/${agent.workspaceId}/approvals/${record.id}`);
}

type ServerRow = { id: string; name: string; about: string | null; ready: number };

/** Only servers of the token's workspace, and only the ones it was made for. */
async function serversOf({ db, agent }: Asking) {
	const { results } = await db
		.prepare(
			`SELECT id, name, about, public_key IS NOT NULL AS ready FROM servers
			 WHERE workspace_id = ?1 AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))
			 ORDER BY name, id`,
		)
		.bind(agent.workspaceId, agent.serverIds && JSON.stringify(agent.serverIds))
		.all<ServerRow>();
	return results;
}

const OVER_PLAN =
	"The workspace has more servers than its plan allows, and this one is over the limit. The owner can change the plan, or remove another server.";
const NOT_READY = "That server isn't connected yet. A person has to finish setting it up.";

async function findServer(asking: Asking, wanted: string) {
	const servers = await serversOf(asking);
	const byName = servers.filter(({ name }) => name === wanted);
	const found = servers.find(({ id }) => id === wanted) ?? byName[0];
	if (!found) {
		return { problem: "You can't use a server with that name. Call list_servers to see yours." };
	}
	if (found.id !== wanted && byName.length > 1) {
		return { problem: "Several servers have that name. Use the id from list_servers." };
	}
	if (!found.ready) {
		return { problem: NOT_READY };
	}
	return found;
}

async function listServers(asking: Asking) {
	const servers = await serversOf(asking);
	if (servers.length === 0) return says("There are no servers you may use yet.");
	const online = new Set(await asking.gate.online());
	const list = await Promise.all(
		servers.map(async ({ id, name, about, ready }) => {
			const rules = await askable(asking.db, asking.agent.workspaceId, id);
			const info = about ? (JSON.parse(about) as ServerInfo) : null;
			return {
				id,
				name,
				state: !ready
					? "not set up yet"
					: !rules?.inPlan
						? "over the plan's limit"
						: online.has(id)
							? "online"
							: "offline",
				...(info?.paused ? { paused: true } : {}),
				databases: info?.databases ?? [],
				rules: {
					onTheServer: info ? info.policy.rules.map(ruleSentence) : [],
					inTheApp: rules ? rules.policy.rules.map(ruleSentence) : [],
				},
			};
		}),
	);
	return says(
		`What no rule mentions: looking is allowed, and every change waits for a person. Both lists of rules hold, and the stricter one wins. Some system files are never allowed.\n${untrusted(JSON.stringify(list, null, "\t"))}`,
	);
}

/**
 * JSON Schema without what some clients can't take: patterns, limits on names, and the largest whole
 * numbers. The same rules are checked here when a tool is called.
 */
function jsonSchema(input: z.ZodObject) {
	const { $schema: _, ...schema } = z.toJSONSchema(input, {
		io: "input",
		override: ({ jsonSchema: part }) => {
			delete part.pattern;
			delete part.propertyNames;
			if (part.minimum === Number.MIN_SAFE_INTEGER) delete part.minimum;
			if (part.maximum === Number.MAX_SAFE_INTEGER) delete part.maximum;
		},
	});
	return schema;
}

/** The answer to tools/list. The same for everyone, and always in the same order. */
export const TOOL_LIST = TOOLS.map(({ name, title, description, input, annotations }) => ({
	name,
	title,
	description,
	inputSchema: jsonSchema(input),
	annotations: { title, ...annotations },
}));

export const findTool = (name: unknown) => TOOLS.find((tool) => tool.name === name);

const CELL =
	'Use text, a whole number, true, false or null. Write other numbers as text, such as "12.50"';

export async function callTool(tool: Tool, input: unknown, asking: Asking): Promise<ToolResult> {
	const checked = tool.input.safeParse(input ?? {});
	if (!checked.success) {
		const problems = checked.error.issues.slice(0, 5).map(({ path, message, code }) => {
			// Only a value for a column can be one of several types.
			const what = code === "invalid_union" ? CELL : message;
			return `- ${path.length ? `${path.join(".")}: ` : ""}${what}`;
		});
		return refuses(`Nothing was asked, because the input isn't right:\n${problems.join("\n")}`);
	}
	return tool.run(checked.data, asking);
}
