import type { Context, Env, MiddlewareHandler } from "hono";
import { validator } from "hono/validator";
import type { ZodType, z } from "zod";

/** Checks a JSON body. The handler reads it with c.req.valid("json"). */
export const body = <S extends ZodType>(schema: S) =>
	validator("json", (value, c: Context): z.output<S> | Response => {
		const parsed = schema.safeParse(value);
		if (parsed.success) return parsed.data;
		const [issue] = parsed.error.issues;
		return c.json({ error: `${issue?.path.join(".") || "Request"}: ${issue?.message}` }, 400);
		// So that the page may leave out what the schema fills in.
	}) as MiddlewareHandler<Env, string, { in: { json: z.input<S> }; out: { json: z.output<S> } }>;
