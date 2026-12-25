import { z } from "zod";
import { emailField, passwordField } from "./schemas";

export const forgotInput = z.object({ email: emailField });
export const resetInput = z.object({ token: z.string().max(100), password: passwordField });
export const confirmInput = z.object({ token: z.string().max(100) });
