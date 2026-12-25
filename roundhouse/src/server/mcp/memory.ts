import type { z } from "zod";
import type { Caller } from "../gateway/keys.ts";
import type { Hub } from "../hub.ts";

export type MemoryTool = {
	name: string;
	description: string;
	input: z.ZodType;
	reads: boolean;
	run(input: unknown): Promise<string>;
};
export const memoryTools = (_hub: Hub, _caller: Caller): MemoryTool[] => [];
