import type { Decision, ErrorCode, RunEvent, RunRequest, Usage } from "../shared/llm.ts";
import type { Model } from "../shared/model.ts";
import { type Loan, localModels } from "./engines/index.ts";
import type { Hub } from "./hub.ts";
import { type Billed, ProviderError } from "./providers/adapter.ts";
import { noticed } from "./providers/health.ts";
import { models, target } from "./providers/models.ts";
import { estimate, sizeOf, tokensIn } from "./quota/estimate.ts";
import { hold, release } from "./quota/holds.ts";
import { record } from "./quota/ledger.ts";
import { modeFor } from "./quota/mode.ts";
import { reported } from "./quota/quotas.ts";
import { redact, secretsMode } from "./redact.ts";
import { choose } from "./router/choose.ts";
import { kindFor } from "./router/corrections.ts";
import { gather } from "./router/facts.ts";
import { failed, recovered } from "./router/rest.ts";
import { token } from "./secrets.ts";

const nothing: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** Another model may do better with these. The rest are the request's own fault, or the person's wish. */
const worthAnother = new Set<ErrorCode>([
	"auth",
	"rate_limit",
	"overloaded",
	"too_long",
	"unreachable",
	"timeout",
	"unknown",
]);

/** After `failed` gave up with `code`, whether this one can still be expected to manage. */
function mayDoBetter(other: Model, failed: Model, code: ErrorCode): boolean {
	// The key or the connection is the provider's, except that every model on our own engines has a server of its own.
	if (code === "auth" || code === "unreachable")
		return other.provider !== failed.provider || other.provider === "engine";
	return code !== "too_long" || other.context >= failed.context;
}

/** What the ledger keeps for the model that stood in: why it was its turn, not what was said of the first. */
const tookOver = (decision: Decision, from: Model, to: Model, why: string): Decision => ({
	...decision,
	chosen: to.id,
	why: `${from.label} couldn't answer, and ${to.label} was the next best. ${why}`,
});

/**
 * The one door: every model call goes through here, whoever makes it.
 * Picks a model, streams its answer, moves to the next best if it fails before writing anything, and writes it down.
 * Never throws; the last event is `done` or `error`.
 */
export async function* dispatch(hub: Hub, request: RunRequest): AsyncGenerator<RunEvent> {
	const mode = modeFor(hub, request);
	const { kind, because }: Pick<Decision, "kind" | "because"> = request.kind
		? { kind: request.kind }
		: kindFor(hub, request);
	const { considered, why, refusal } = choose(gather(hub, request, kind, mode));
	if (refusal) {
		yield { type: "error", ...refusal };
		return;
	}
	const all = new Map(models(hub).map((model) => [model.id, model]));
	/** Still worth trying, best first. */
	let left = considered.flatMap((one) => (one.out ? [] : [all.get(one.model)!]));
	let decision: Decision = { id: token(), kind, because, mode, chosen: left[0]!.id, why, considered };
	yield { type: "routed", decision };
	hub.bus.tell("routing", decision.id, { chosen: decision.chosen, kind });

	let guard: ReturnType<typeof redact> | undefined;
	const signal = request.signal ? AbortSignal.any([request.signal, hub.closing]) : hub.closing;
	for (let model = left.shift(); model; model = left.shift()) {
		const { id } = model;
		let started = performance.now();
		let loan: Loan | undefined;
		let firstMs: number | null = null;
		let wrote = false;
		let written = 0;
		let sent = false;
		let answer = request.answer;
		let finished = false;
		const held = hold(hub, request, model, decision);
		if ("out" in held) {
			// Others took the last of it since the choice was made.
			const next = left[0];
			if (next) {
				yield { type: "switched", from: id, to: next.id, why: held.out };
				decision = tookOver(decision, model, next, held.out);
				continue;
			}
			yield { type: "error", code: "quota", message: held.out, retryAt: held.resetsAt ?? undefined };
			return;
		}
		// The provider may have handed the request to a model of its own choice. Its name and price go in the ledger.
		const ran = (name: string): Model =>
			name === model.name
				? model
				: (all.get(`${model.provider}/${name}`) ?? {
						...model,
						id: `${model.provider}/${name}`,
						name,
						label: name,
						price: { input: null, output: null, cacheRead: null, cacheWrite: null },
						longPrice: undefined,
					});
		const finish = (status: "ok" | "error" | "stopped", { name, usage }: Billed, error?: string) => {
			finished = true;
			return release(hub, held.id, () =>
				record(hub, {
					request,
					decision: { ...decision, chosen: ran(name).id },
					model: ran(name),
					usage,
					firstMs,
					totalMs: Math.round(performance.now() - started),
					status,
					error,
					answer,
				}),
			);
		};
		// An answer cut short is charged for, but nobody says how much, so it is estimated.
		const cutShort = (): Billed => ({
			name: model.name,
			usage:
				// Stopped while it was still thinking: the prompt was read by then.
				firstMs === null && !(sent && signal.aborted)
					? nothing
					: { ...nothing, input: estimate(request).input, output: tokensIn(written) },
		});
		try {
			const to = target(hub, model);
			if (model.provider === "engine") {
				const local = localModels(hub);
				const why = local.wait(model.name);
				if (why) yield { type: "waiting", model: id, why };
				loan = await local.borrow(model.name, signal);
				Object.assign(to, { baseUrl: `${loan.url}/v1`, key: loan.key });
				if (loan.model) to.name = loan.model;
				if (why) yield { type: "waiting", model: id, why: `${model.label} is reading the conversation.` };
				// Loading happens once; the ledger's times are about the model.
				started = performance.now();
			}
			// The router ruled these out already. Looked at once more here, because what left can't be taken back.
			if (!to.local && (request.private || mode === "local"))
				throw new ProviderError("no_model", `${model.label} runs in the cloud, and this has to stay here.`);
			const adapter = hub.adapters[to.protocol];
			// Only to the model it was written for: another one would refuse what is meant for this one.
			let raw =
				request.raw && id === request.model && adapter.takes?.(to, request.raw) ? request.raw : undefined;
			let { messages, tools, format } = request;
			let replaced = false;
			if (!to.local) {
				const first = guard === undefined;
				guard ??= redact(hub, request);
				if (guard?.count) {
					replaced = secretsMode(hub, request.who.project) === "replace";
					if (first) yield { type: "secrets", count: guard.count, kinds: guard.kinds, kept: replaced };
					if (replaced) {
						// As the app sent it, the secrets are still in it.
						if (raw?.cant)
							throw new ProviderError(
								"bad_request",
								`There is a key or a password in this (${guard.kinds.join(", ")}). It can only be replaced in a request that the hub can translate, and this one it can't: ${raw.cant}`,
							);
						raw = undefined;
						messages = guard.messages;
						tools = guard.hide(tools);
						format = guard.hide(format);
					}
				}
			}
			// Apps ask for more than some models can write, and providers refuse that.
			const wanted = request.maxOutput && Math.min(request.maxOutput, model.maxOutput ?? request.maxOutput);
			// Thinking that the provider doesn't show can't be seen passing a limit, so it gets no more than is left.
			const capped = !raw && held.most < (wanted ?? model.maxOutput ?? 4096);
			const maxOutput = capped ? held.most : wanted;
			const stream = adapter.stream(to, { ...request, messages, tools, format, raw, maxOutput, signal });
			sent = true;
			for await (const event of guard && replaced ? guard.answer(stream) : stream) {
				if (event.type === "limits") {
					reported(hub, model.provider, id, event.limits);
					continue;
				}
				firstMs ??= Math.round(performance.now() - started);
				if (event.type === "done") {
					const { billed = [{ name: model.name, usage: event.usage }], ...rest } = event;
					const answered = billed.at(-1)!;
					const by = ran(answered.name);
					const before = billed
						.slice(0, -1)
						.map((one) =>
							one.beside ? finish("ok", one) : finish("error", one, `Declined. ${by.label} took over.`),
						);
					const row = finish("ok", answered);
					recovered(hub, model);
					noticed(hub, model.provider);
					yield {
						...rest,
						cost: before.reduce((sum, one) => sum + one.cost, row.cost),
						unpriced: row.unpriced || before.some((one) => one.unpriced),
						model: by.id,
						ledger: row.id,
						note:
							event.note ??
							(capped && event.stop === "length"
								? "It was cut short, because that was all a limit on the Usage page had room for."
								: undefined) ??
							(by === model ? undefined : `${model.label} declined this, so ${by.label} answered.`),
					};
					return;
				}
				// Thinking alone can be thrown away and done again, except by an app that was shown it.
				wrote ||= event.type !== "thinking" || request.who.type === "app";
				if (event.type === "raw") {
					written += event.wrote ?? 0;
					answer = event.id ?? answer;
				}
				if (event.type === "text" || event.type === "thinking") written += sizeOf(event.text);
				else if (event.type === "tool_call") written += JSON.stringify(event.args ?? null).length;
				// A tool call, or an answer in a format, comes whole when it is finished. Stopping then saves nothing.
				const full = event.type === "tool_call" || request.format ? null : held.grow(tokensIn(written));
				yield event;
				if (full)
					throw new ProviderError(
						"quota",
						`${full.out} This answer was stopped there.`,
						full.resetsAt ? new Date(full.resetsAt) : undefined,
					);
			}
			throw new ProviderError("unknown", "The answer stopped before it was finished.");
		} catch (error) {
			const problem = signal.aborted
				? new ProviderError("stopped", "Stopped.")
				: error instanceof ProviderError
					? error
					: new ProviderError("unknown", error instanceof Error ? error.message : String(error));
			const billed = (error instanceof ProviderError && error.billed) || [cutShort()];
			for (const one of billed)
				finish(problem.code === "stopped" ? "stopped" : "error", one, problem.message);
			failed(hub, model, problem);
			noticed(hub, model.provider, problem.code);
			left = left.filter((other) => mayDoBetter(other, model, problem.code));
			const next = left[0];
			if (!wrote && next && worthAnother.has(problem.code)) {
				yield { type: "switched", from: id, to: next.id, why: problem.message };
				decision = tookOver(decision, model, next, problem.message);
				continue;
			}
			yield {
				type: "error",
				code: problem.code,
				message: problem.message,
				retryAt: problem.retryAt?.toISOString(),
				raw: problem.raw,
			};
			return;
		} finally {
			loan?.release();
			// Whoever was reading walked away in the middle.
			if (!finished) finish("stopped", cutShort(), "Stopped.");
		}
	}
}
