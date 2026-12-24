import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import type { Role, User } from "../shared/schemas";

export type AppEnv = {
	Bindings: Env;
	Variables: { user: User; sessionId: string; workspaceId: string; role: Role };
};

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 429, message: string): never => {
	throw new HTTPException(status, { message });
};

/** The request's JSON body, checked. Answers 400 with the first problem. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	const result = schema.safeParse(await c.req.json().catch(() => null));
	if (!result.success) return fail(400, result.error.issues[0]?.message ?? "Invalid request");
	return result.data;
}
