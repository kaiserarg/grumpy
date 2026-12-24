import { z } from "zod";
import { weakness } from "./passwords";

export const emailField = z
	.string()
	.trim()
	.toLowerCase()
	.max(254)
	.pipe(z.email("Enter a valid email"));
export const passwordField = z
	.string()
	.min(10, "Use at least 10 characters")
	.max(200)
	.superRefine((password, c) => {
		const message = weakness(password);
		if (message) c.addIssue({ code: "custom", message });
	});

/** Request bodies, checked by the API and reused by the forms. */
export const signupInput = z.object({
	name: z.string().trim().min(1, "Enter your name").max(80),
	email: emailField,
	password: passwordField,
	workspace: z.string().trim().min(1).max(80).optional(),
	invite: z.string().max(100).optional(),
});
export const loginInput = z.object({
	email: emailField,
	password: z.string().min(1, "Enter your password").max(200),
});
export const workspaceInput = z.object({
	name: z.string().trim().min(1, "Enter a name").max(80),
});

export type Role = "owner" | "admin" | "member";
export type User = { id: string; email: string; name: string };
export type Workspace = { id: string; name: string; role: Role };
export type Member = { id: string; name: string; email: string; role: Role };
export type Me = {
	user: User;
	workspaces: Workspace[];
	/** True when they should be asked to confirm their email. Never while the app can't send email. */
	confirmEmail: boolean;
	/** True for the people who run the business, who can open /admin. */
	admin: boolean;
};
