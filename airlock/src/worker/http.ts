import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { weakness } from "../shared/passwords";
import type { Role, User } from "../shared/schemas";

/** Settings and secrets that may be missing: `optional` in cloudflare.config.ts. */
export type Settings = {
	/** Stripe. Billing is off until the first two are set. See the README. */
	STRIPE_SECRET_KEY?: string;
	STRIPE_WEBHOOK_SECRET?: string;
	/** "yes" lets the app start with a live key. */
	STRIPE_ALLOW_LIVE?: string;
	/** Another address for Stripe's API, for tests in a browser. */
	STRIPE_API_URL?: string;
};

export type AppEnv = {
	Bindings: Env & Settings;
	Variables: { user: User; sessionId: string; workspaceId: string; role: Role };
};

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 429, message: string): never => {
	throw new HTTPException(status, { message });
};

/** `body` refuses other easy passwords, but it can't know whose the password is. */
export function refuseOwnEmail(password: string, email: string) {
	const problem = weakness(password, email);
	if (problem) fail(400, problem);
}

/** The request's JSON body, checked. Answers 400 with the first problem. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	const result = schema.safeParse(await c.req.json().catch(() => null));
	if (!result.success) return fail(400, result.error.issues[0]?.message ?? "Invalid request");
	return result.data;
}
