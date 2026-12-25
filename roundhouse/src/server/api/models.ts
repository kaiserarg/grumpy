import { type Context, Hono } from "hono";
import { z } from "zod";
import { ModelEdits, NewKey, NewProvider } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { catalog, refreshCatalog } from "../providers/catalog.ts";
import { check, look } from "../providers/health.ts";
import {
	addProvider,
	changeProvider,
	forgetKey,
	offers,
	Problem,
	provider,
	removeProvider,
	setKey,
} from "../providers/keys.ts";
import { editModel, models, providers } from "../providers/models.ts";
import { work } from "../providers/work.ts";
import { body } from "./check.ts";

const Change = z
	.object({ enabled: z.boolean(), name: z.string().trim().min(1).max(60) })
	.partial()
	.strict();

/** Answers with what `work` returns, or with the reason a person can read. */
async function answer<T extends object>(c: Context, work: () => T | Promise<T>) {
	try {
		return c.json(await work());
	} catch (error) {
		if (error instanceof Problem) return c.json({ error: error.message }, error.status);
		throw error;
	}
}

export const modelRoutes = (hub: Hub) => {
	const everything = () => {
		const { at, entries } = catalog(hub);
		return {
			providers: providers(hub),
			/** Also the ones turned off: hundreds, with OpenRouter. */
			models: models(hub),
			offers: offers(hub),
			catalog: { updatedAt: at, models: entries.length },
		};
	};
	const edit = (id: string, change: ModelEdits | null) => {
		const model = editModel(hub, id, change);
		if (!model) throw new Problem(404, "There is no such model.");
		hub.bus.tell("models", id);
		return model;
	};
	return (
		new Hono()
			.get("/", (c) => c.json(everything()))
			.get("/work", (c) => c.json(work(hub)))
			.post("/look", (c) =>
				answer(c, async () => {
					await look(hub);
					const local = providers(hub).filter((one) => one.local && one.enabled);
					await Promise.all(local.map((one) => check(hub, one.id)));
					return everything();
				}),
			)
			.post("/catalog", (c) =>
				answer(c, async () => {
					await refreshCatalog(hub, true).catch(() => {
						throw new Problem(
							502,
							"The list of prices couldn't be fetched. The one from before is still used.",
						);
					});
					const on = providers(hub).filter((one) => one.enabled && !one.local);
					await Promise.all(on.map((one) => check(hub, one.id)));
					return everything();
				}),
			)
			.post("/providers", body(NewProvider), (c) => answer(c, () => addProvider(hub, c.req.valid("json"))))
			.patch("/providers/:id", body(Change), (c) =>
				answer(c, () => changeProvider(hub, c.req.param("id"), c.req.valid("json"))),
			)
			.delete("/providers/:id", (c) =>
				answer(c, () => {
					removeProvider(hub, c.req.param("id"));
					return { removed: true };
				}),
			)
			.post("/providers/:id/check", (c) =>
				answer(c, async () => {
					const id = c.req.param("id");
					provider(hub, id);
					await check(hub, id);
					return provider(hub, id).shown;
				}),
			)
			.put("/providers/:id/key", body(NewKey), (c) =>
				answer(c, () => setKey(hub, c.req.param("id"), c.req.valid("json"))),
			)
			.delete("/providers/:id/key", (c) => answer(c, () => forgetKey(hub, c.req.param("id"))))
			// A model's id has slashes in it.
			.patch("/entry/:id{.+}", body(ModelEdits), (c) =>
				answer(c, () => edit(c.req.param("id"), c.req.valid("json"))),
			)
			.delete("/edits/:id{.+}", (c) => answer(c, () => edit(c.req.param("id"), null)))
	);
};
