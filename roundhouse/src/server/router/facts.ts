import type { Kind, Mode, RunRequest } from "../../shared/llm.ts";
import type { Hub } from "../hub.ts";
import { models, providers } from "../providers/models.ts";
import type { Facts } from "./choose.ts";

/** Reads what the router needs to know from the database. */
export function gather(hub: Hub, request: RunRequest, kind: Kind, mode: Mode): Facts {
	const byId = new Map(providers(hub).map((provider) => [provider.id, provider]));
	return {
		kind,
		mode,
		wanted: request.model === "auto" ? null : request.model,
		avoid: request.avoid ?? [],
		needs: {
			context: 0,
			output: 0,
			images: false,
			tools: !!request.tools?.length,
			private: !!request.private,
		},
		last: null,
		models: models(hub).map((model) => ({
			...model,
			provider_: byId.get(model.provider)!,
			stats: { good: 0, bad: 0 },
			speed: { firstMs: null, perSecond: null },
			quota: { pressure: 0, spare: false, out: null },
			restUntil: null,
		})),
		now: hub.now().toISOString(),
		random: Math.random,
	};
}
