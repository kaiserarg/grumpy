import { Hono } from "hono";
import { type Decision, Kind, type RunRequest, type Who } from "../../shared/llm.ts";
import { Correct, Feedback, Pick, Preview, type Previewed, type Routing } from "../../shared/routing.ts";
import type { Hub } from "../hub.ts";
import { models } from "../providers/models.ts";
import { hubMode, modeFor } from "../quota/mode.ts";
import { choose } from "../router/choose.ts";
import {
	correct,
	correctAnswer,
	corrections,
	forgetCorrection,
	kindFor,
	pickOf,
	setPick,
} from "../router/corrections.ts";
import { gather } from "../router/facts.ts";
import { feedback } from "../router/learn.ts";
import { body } from "./check.ts";

/** What it would most likely choose: no trying out of others. */
const steady = () => 0.5;

function preview(hub: Hub, ask: Preview): Previewed | undefined {
	const list = (type: "project" | "app") =>
		hub.db.get<{ private?: number }>(`SELECT * FROM ${type}s WHERE id = ?`, ask.for!.id);
	const asker = ask.for && list(ask.for.type);
	if (ask.for && !asker) return;
	const who: Who =
		ask.for?.type === "app"
			? { type: "app", id: ask.for.id }
			: ask.for
				? { type: "task", id: "preview", project: ask.for.id }
				: { type: "chat", id: "preview" };
	const request: RunRequest = {
		model: ask.model ?? "auto",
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
		private: ask.private || (ask.for?.type === "app" && !!asker?.private),
		who,
	};
	const { kind, because } = kindFor(hub, request);
	const mode = ask.mode ?? modeFor(hub, request);
	const { considered, why, refusal } = choose({ ...gather(hub, request, kind, mode), random: steady });
	const labels = new Map(models(hub).map((model) => [model.id, model.label]));
	const names = Object.fromEntries(considered.map(({ model }) => [model, labels.get(model) ?? model]));
	return { kind, because, mode, chosen: refusal ? null : considered[0]!.model, why, considered, names };
}

function overview(hub: Hub): Routing {
	const mode = hubMode(hub);
	const all = models(hub).filter((model) => model.enabled);
	const usual: RunRequest = {
		model: "auto",
		messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(2_000) }] }],
		who: { type: "chat", id: "preview" },
	};
	const kinds = Kind.options.map((kind) => {
		const request =
			kind === "agent" ? { ...usual, tools: [{ name: "any", description: "", schema: {} }] } : usual;
		const { considered, why, refusal } = choose({ ...gather(hub, request, kind, mode), random: steady });
		return { kind, pick: pickOf(hub, kind), now: refusal ? null : considered[0]!.model, why };
	});
	const labels = new Map(models(hub).map((model) => [model.id, model.label]));
	const named = kinds.flatMap(({ pick, now }) => [pick, now]).filter((id) => id !== null);
	return {
		kinds,
		names: Object.fromEntries(named.map((id) => [id, labels.get(id) ?? id])),
		models: all.map(({ id, label, tools }) => ({ id, name: label, tools })),
		mode,
		projects: hub.db.all("SELECT id, name, mode FROM projects ORDER BY name"),
		apps: hub.db
			.all<{ id: string; name: string; mode: Routing["mode"] | null; private: number }>(
				"SELECT id, name, mode, private FROM apps ORDER BY name",
			)
			.map((app) => ({ ...app, private: !!app.private })),
		corrections: corrections(hub),
	};
}

export const routing = (hub: Hub) =>
	new Hono()
		.get("/", (c) => c.json(overview(hub)))
		.post("/feedback", body(Feedback), (c) => {
			const { ledger, signal } = c.req.valid("json");
			if (!feedback(hub, ledger, signal)) return c.json({ error: "That answer isn't in the ledger." }, 404);
			return c.json({ ok: true });
		})
		.post("/preview", body(Preview), (c) => {
			const found = preview(hub, c.req.valid("json"));
			return found ? c.json(found) : c.json({ error: "That project or app was removed." }, 404);
		})
		.post("/corrections", body(Correct), (c) => {
			const said = c.req.valid("json");
			if ("text" in said) correct(hub, said.text, said.kind);
			else if (!correctAnswer(hub, said.ledger, said.kind))
				return c.json(
					{ error: "What was asked isn't kept any more, so there is nothing to compare with." },
					409,
				);
			return c.json({ ok: true });
		})
		.delete("/corrections/:id", (c) =>
			forgetCorrection(hub, Number(c.req.param("id")))
				? c.json({ ok: true })
				: c.json({ error: "That was removed already." }, 404),
		)
		.put("/kinds/:kind", body(Pick), (c) => {
			const kind = Kind.safeParse(c.req.param("kind"));
			if (!kind.success) return c.json({ error: "There is no such kind of work." }, 404);
			const { model } = c.req.valid("json");
			const found = model === null || models(hub).find((one) => one.id === model && one.enabled);
			if (!found) return c.json({ error: "That model isn't on the Models page, or it is turned off." }, 400);
			if (kind.data === "agent" && found !== true && !found.tools)
				return c.json({ error: `${found.label} can't use tools, which agents need.` }, 400);
			setPick(hub, kind.data, model);
			return c.json({ ok: true });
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
