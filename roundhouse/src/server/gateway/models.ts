// Which model a program means, and the list it can choose from.
import { Mode, modeNames, type Raw } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { models, providers } from "../providers/models.ts";
import type { Caller } from "./keys.ts";
import { type Json, Refused } from "./protocol.ts";

/** Off only stops the hub from choosing, so it is nothing to ask for. */
const autos = Mode.options.filter((mode) => mode !== "off");

export function usable(hub: Hub, caller: Caller): Model[] {
	const on = new Set(
		providers(hub)
			.filter((provider) => provider.enabled)
			.map((provider) => provider.id),
	);
	return models(hub).filter(
		(model) => model.enabled && on.has(model.provider) && (model.local || !caller.private),
	);
}

/** "auto", "auto:thrifty", our id, or the name its provider gave it, also with a date or "[1m]" behind it. */
export function resolve(
	hub: Hub,
	caller: Caller,
	asked: string,
	speaks: Raw["protocol"],
): { model: string; mode?: Mode } {
	const name = asked.trim();
	if (!name || name === "auto") return { model: "auto" };
	if (name.startsWith("auto:")) {
		const mode = autos.find((one) => `auto:${one}` === name);
		if (mode) return { model: "auto", mode };
		throw new Refused(
			"not_found",
			`There is no mode "${name.slice(5)}". Use one of ${autos.map((one) => `auto:${one}`).join(", ")}.`,
		);
	}
	const all = usable(hub, caller);
	const spoken = new Map(providers(hub).map((provider) => [provider.id, provider.protocol]));
	// Of two providers with the same model, the one that speaks the program's language can take the request as it is.
	const own = (model: Model) => +(spoken.get(model.provider) === speaks);
	const find = (fits: (model: Model) => boolean) => all.filter(fits).sort((a, b) => own(b) - own(a))[0];
	const plain = name.replace(/\[\w+\]$/, "");
	for (const wanted of new Set([name, plain, plain.replace(/-\d{8}$/, "")])) {
		const model =
			find((one) => one.id === wanted) ??
			find((one) => one.name === wanted) ??
			find((one) => one.name.endsWith(`/${wanted}`));
		if (model) return { model: model.id };
	}
	const elsewhere = models(hub).find((model) => model.id === plain || model.name === plain);
	throw new Refused(
		"not_found",
		!elsewhere
			? `The hub has no model "${name}". GET /v1/models lists them, and "auto" lets the hub choose.`
			: caller.private && !elsewhere.local
				? `"${name}" isn't on this machine, and ${caller.name} may only use models that are.`
				: `"${name}" is turned off. Turn it on on the Models page.`,
	);
}

/** One entry that OpenAI's and Anthropic's own programs can both read. */
const entry = (id: string, label: string, by: string, model?: Model): Json => ({
	id,
	object: "model",
	created: 0,
	owned_by: by,
	type: "model",
	display_name: label,
	created_at: "1970-01-01T00:00:00Z",
	...(model ? { max_input_tokens: model.context, max_tokens: model.maxOutput } : {}),
});

export function entries(hub: Hub, caller: Caller): Json[] {
	const names = new Map(providers(hub).map((provider) => [provider.id, provider.name]));
	return [
		entry("auto", "Auto: the hub chooses", "roundhouse"),
		...autos
			.filter((mode) => mode !== "auto")
			.map((mode) => entry(`auto:${mode}`, `Auto: ${modeNames[mode].toLowerCase()}`, "roundhouse")),
		...usable(hub, caller).map((model) =>
			entry(model.id, model.label, names.get(model.provider) ?? model.provider, model),
		),
	];
}
