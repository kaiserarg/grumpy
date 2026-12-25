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

// Control characters, half characters, blanks that look like nothing, and marks that turn text around.
// The joiners \u200C and \u200D stay: emoji and several languages need them.
const HIDDEN =
	/[\p{Cc}\p{Cs}\u115F\u1160\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\u2800\u3164\uFEFF\uFFA0]/gu;

/**
 * The name of a person or a workspace. Names are put in emails to people who don't know the app, so
 * they are one line of text that can be seen, without a link.
 */
export const nameField = (empty: string) =>
	z
		.string()
		.max(1000)
		.transform((name) => name.replace(/\s+/g, " ").replace(HIDDEN, "").trim())
		.pipe(
			z
				.string()
				.regex(/[\p{L}\p{N}\p{P}\p{S}]/u, empty)
				.max(80, "Use at most 80 characters")
				.refine((name) => !/:\/\/|\bwww\./i.test(name), "Leave out the web address"),
		);

/** Request bodies, checked by the API and reused by the forms. */
export const signupInput = z.object({
	name: nameField("Enter your name"),
	email: emailField,
	password: passwordField,
	workspace: nameField("Enter a workspace name").optional(),
	invite: z.string().max(100).optional(),
});
export const loginInput = z.object({
	email: emailField,
	password: z.string().min(1, "Enter your password").max(200),
});
export const workspaceInput = z.object({
	name: nameField("Enter a name"),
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
