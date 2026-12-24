import { z } from "zod";
import { policySchema } from "../gate/policy";
import { workspaceInput } from "./schemas";

export const serverInput = workspaceInput;
/** `policy: null` makes the server follow the workspace's rules again. */
export const serverChanges = z.object({
	name: workspaceInput.shape.name.optional(),
	policy: policySchema.nullable().optional(),
});
/** How long a code to connect a server works. It works once. */
export const CODE_MINUTES = 10;
