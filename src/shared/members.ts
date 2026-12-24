import { z } from "zod";

export const roleInput = z.object({ role: z.enum(["admin", "member"]) });
export const inviteInput = z.object({
	role: z.enum(["admin", "member"]),
	/** Whether the link stops working once someone has joined with it. */
	singleUse: z.boolean().default(true),
});
export const ownerInput = z.object({ userId: z.string().min(1).max(100) });
export const deleteWorkspaceInput = z.object({ name: z.string().max(200) });

export type Invite = {
	id: string;
	role: "admin" | "member";
	singleUse: boolean;
	createdBy: string;
	expiresAt: number;
};
