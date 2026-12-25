import { Hono } from "hono";
import { z } from "zod";
import { answer, waiting } from "../agents/approve.ts";
import { sandbox } from "../agents/sandbox.ts";
import type { Hub } from "../hub.ts";

const Body = z.object({ answer: z.enum(["yes", "no", "always"]) });

export const approvals = (hub: Hub) =>
	new Hono()
		.get("/", async (c) => c.json({ waiting: waiting(hub), sandbox: await sandbox(hub) }))
		.post("/:id", async (c) => {
			const body = Body.safeParse(await c.req.json().catch(() => null));
			if (!body.success) return c.json({ error: "Answer with yes, no or always." }, 400);
			if (!answer(hub, c.req.param("id"), body.data.answer))
				return c.json({ error: "This was answered already." }, 409);
			return c.json({ ok: true });
		});
