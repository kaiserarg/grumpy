import { z } from "zod";
import { workspaceInput } from "./schemas";

/** A new token for an agent. */
export const agentInput = z.object({
	name: workspaceInput.shape.name,
	/** Servers it may use. Null means every server, new ones included. */
	serverIds: z
		.array(z.string().min(1).max(100))
		.min(1, "Choose at least one server")
		.max(100)
		.nullable(),
});
