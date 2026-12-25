import { type Context, Hono } from "hono";
import type { Decision, Mode, RunRequest } from "../../shared/llm.ts";
import { Feedback, Preview } from "../../shared/routing.ts";
import type { Hub } from "../hub.ts";
import { choose } from "../router/choose.ts";
import { gather } from "../router/facts.ts";
import { kindOf } from "../router/kind.ts";
import { feedback } from "../router/learn.ts";

const body = async (c: Context): Promise<unknown> => c.req.json().catch(() => null);

export const routing = (hub: Hub) =>
	new Hono()
		.post("/feedback", async (c) => {
			const input = Feedback.safeParse(await body(c));
			if (!input.success) return c.json({ error: "Send { ledger, signal: up, down, none or retry }." }, 400);
			if (!feedback(hub, input.data.ledger, input.data.signal))
				return c.json({ error: "That answer isn't in the ledger." }, 404);
			return c.json({ ok: true });
		})
		.post("/preview", async (c) => {
			const input = Preview.safeParse(await body(c));
			if (!input.success) return c.json({ error: "Send { text }, and what else it needs." }, 400);
			const ask = input.data;
			const request: RunRequest = {
				model: ask.model,
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: ask.text },
							...(ask.images ? [{ type: "image" as const, mime: "image/png", data: "" }] : []),
						],
					},
				],
				tools: ask.tools ? [{ name: "any", description: "", schema: {} }] : undefined,
				private: ask.private,
				who: { type: "system", id: "preview" },
			};
			const kind = kindOf(request);
			const mode = ask.mode ?? hub.db.setting<Mode>("mode", "auto");
			// No exploring: what it would most likely pick.
			const { considered, why, refusal } = choose({ ...gather(hub, request, kind, mode), random: () => 0.5 });
			return c.json({ kind, mode, chosen: refusal ? null : considered[0]!.model, why, considered });
		})
		/** One decision, and the calls that were made for it: more than one when a model failed and another took over. */
		.get("/:id", (c) => {
			const rows = hub.db.all<{
				id: number;
				model: string;
				status: string;
				error: string | null;
				decision: string;
			}>(
				"SELECT id, model, status, error, decision FROM ledger WHERE json_extract(decision, '$.id') = ? AND decision IS NOT NULL ORDER BY id",
				c.req.param("id"),
			);
			if (!rows.length) return c.json({ error: "There is no such decision." }, 404);
			// Each row's own `chosen` is the model of that call. The first is what the router picked.
			const decision = JSON.parse(rows[0]!.decision) as Decision;
			return c.json({ decision, calls: rows.map(({ decision: _, ...row }) => row) });
		});
