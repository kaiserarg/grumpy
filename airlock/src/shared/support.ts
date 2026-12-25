import { z } from "zod";
import { emailField } from "./schemas";

export const MESSAGE_LENGTH = 5000;
/** `email` is only for people who aren't signed in. The others get their answer at their account's. */
export const messageInput = z.object({
	email: emailField.optional(),
	text: z.string().trim().min(1, "Write a message").max(MESSAGE_LENGTH, "That message is too long"),
});
