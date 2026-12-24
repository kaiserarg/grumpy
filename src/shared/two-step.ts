import { z } from "zod";

/** A code from the app, or a recovery code. Spaces and dashes don't matter. */
const code = z
	.string()
	.max(40)
	.transform((text) => text.toLowerCase().replace(/[\s-]/g, ""))
	.pipe(z.string().min(1, "Enter the code"));

export const codeInput = z.object({ code });
export const secondStepInput = z.object({ token: z.string().max(100), code });
export const twoStepPasswordInput = z.object({
	password: z.string().min(1, "Enter your password").max(200),
});

/** The answer to a right password. `codeFor` goes back with the code, when there is a second step. */
export type SignIn = { codeFor: string | null };

export type TwoStep = { enabled: boolean; codesLeft: number };
/** What an authenticator app needs: `uri` as a QR code, or `secret` typed in. */
export type TwoStepSetup = { secret: string; uri: string };
