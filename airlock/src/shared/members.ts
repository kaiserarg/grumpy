import { z } from "zod";
import { emailField } from "./schemas";

export const roleInput = z.object({ role: z.enum(["admin", "member"]) });
export const inviteInput = z.object({
	role: z.enum(["admin", "member"]),
	/** Whether the link stops working once someone has joined with it. */
	singleUse: z.boolean().default(true),
	/** Where to send the link, besides showing it. */
	email: emailField.optional(),
});
/** `emailed` is false when it wasn't asked for, or the app can't send email yet: the link has to be copied. */
export type NewInvite = { token: string; emailed: boolean };
export const ownerInput = z.object({ userId: z.string().min(1).max(100) });
export const deleteWorkspaceInput = z.object({ name: z.string().max(200) });

export type Invite = {
	id: string;
	role: "admin" | "member";
	singleUse: boolean;
	createdBy: string;
	/** Where it was sent, if it was. */
	email: string | null;
	expiresAt: number;
};
