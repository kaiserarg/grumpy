// What agents know about a project, for a program outside the hub. It writes as an agent, under the app's name.
import { type Crosstie, open } from "crosstie";
import { z } from "zod";
import { Refused } from "../board/store.ts";
import type { Caller } from "../gateway/keys.ts";
import type { Hub } from "../hub.ts";
import { project, projectOf } from "./tasks.ts";

type MemoryTool<S extends z.ZodType = z.ZodType> = {
	name: string;
	description: string;
	input: S;
	reads: boolean;
	run(input: z.output<S>): Promise<string>;
};
const tool = <S extends z.ZodType>(one: MemoryTool<S>) => one as unknown as MemoryTool;

export function memoryTools(hub: Hub, caller: Caller): MemoryTool[] {
	const by = { agent: caller.name, run: `app-${caller.id}`, trust: "agent" as const };
	const using = async (wanted: string | undefined, work: (memory: Crosstie) => Promise<string>) => {
		const { path } = projectOf(hub, wanted);
		let memory: Crosstie | undefined;
		try {
			memory = await open(path);
			return await work(memory);
		} catch (error) {
			if (error instanceof Refused || !(error instanceof Error)) throw error;
			// Crosstie says what was wrong with a request in sentences that a model can act on.
			throw new Refused(error.message.slice(0, 1000), 400);
		} finally {
			memory?.close();
		}
	};
	return [
		tool({
			name: "recall",
			description:
				"What earlier agents learned about a project and still holds on the commit checked out in its folder: facts, decisions, rules, and what was tried and failed. Ask before you explore or change something.",
			input: z.object({
				project,
				query: z.string().max(1000).optional().describe("What you want to know, in words"),
				files: z
					.array(z.string().max(1000))
					.max(50)
					.optional()
					.describe('Files you will touch: "src/a.ts" or "src/a.ts#name"'),
				budget: z.number().int().min(200).max(8000).default(1500).describe("Tokens, at most"),
			}),
			reads: true,
			run: ({ project, query, files, budget }) =>
				using(project, async (memory) => {
					const found = await memory.recall({ query, files, budget });
					if (!found.pieces.length) return "Nothing is known about that yet.";
					return found.left
						? `${found.text}\n\n(${found.left} more. Ask for more with a larger budget.)`
						: found.text;
				}),
		}),
		tool({
			name: "remember",
			description:
				"Keeps one thing you established, for whoever works on this project next. Worth it: what took effort to find out, a decision and its reason, an approach that failed. Not: what the code plainly says, or what you are about to do.",
			input: z.object({
				project,
				kind: z.enum(["fact", "decision", "rule", "failed", "question", "howto"]),
				claim: z.string().min(1).max(240).describe("One sentence that makes sense on its own"),
				why: z.string().max(2000).optional().describe("The reason, or the detail"),
				ties: z
					.array(z.string().max(1000))
					.max(20)
					.optional()
					.describe('The code it is about: "src/a.ts#name". When that changes, the piece is marked'),
				from: z.array(z.string().max(64)).max(20).optional().describe("Ids of pieces it rests on"),
			}),
			reads: false,
			run: ({ project, ...input }) =>
				using(project, async (memory) => {
					const result = await memory.remember({ ...input, by });
					hub.bus.tell("memory");
					const id = result.piece.id.slice(0, 8);
					if (result.status === "known") return `Known already, as [${id}]: ${result.piece.claim}`;
					const against = result.conflicts.map(
						({ piece }) => `\nThis may contradict [${piece.id.slice(0, 8)}]: ${piece.claim}`,
					);
					return `Kept as [${id}].${against.join("")}`;
				}),
		}),
		tool({
			name: "refute",
			description:
				"Marks something in the memory as false, after you checked it yourself. Say what you found.",
			input: z.object({
				project,
				id: z.string().min(4).max(64),
				reason: z.string().min(1).max(2000),
			}),
			reads: false,
			run: ({ project, id, reason }) =>
				using(project, async (memory) => {
					await memory.refute(id, reason, by);
					hub.bus.tell("memory");
					return `[${id}] no longer counts.`;
				}),
		}),
	];
}
