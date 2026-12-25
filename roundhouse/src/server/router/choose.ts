import type { Considered, ErrorCode, Kind, Mode } from "../../shared/llm.ts";
import type { Model, Provider } from "../../shared/model.ts";
import { ratesFor } from "../../shared/price.ts";

/** Everything the choice depends on. choose() reads nothing else, so any choice can be replayed in a test. */
export type Facts = {
	kind: Kind;
	mode: Mode;
	/** A named model, or null for "you pick". */
	wanted: string | null;
	/** Another model may be used when the named one can't take it. */
	fallback: boolean;
	avoid: string[];
	/** The model the person chose for this kind of work. It goes first whenever it can take the request. */
	pick?: string | null;
	/** The smallest tier that will do. */
	floor: number;
	/** Tokens. `output` is a guess by kind of work, or less when the request sets a lower limit. */
	needs: { context: number; output: number; images: boolean; tools: boolean; private: boolean };
	/** The model this thread used last, and how many tokens of it are probably cached. */
	last: { model: string; cached: number } | null;
	models: (Model & {
		provider_: Pick<Provider, "enabled" | "health" | "hasKey" | "needsKey" | "name">;
		/** What was seen of this model at this kind of work, faded by age. Without the prior, which is added here. */
		stats: { good: number; bad: number };
		speed: { firstMs: number | null; perSecond: number | null };
		/** 0 plenty left, 1 about to run out. `out`: a hard quota is used up. */
		quota: { pressure: number; spare: boolean; out: string | null; resetsAt?: string | null };
		/** Not worth trying before this time, after failures. */
		restUntil: string | null;
	})[];
	now: string;
	/** From 0 to 1, for Thompson sampling. 0.5 means no exploring. */
	random: () => number;
};
type Candidate = Facts["models"][number];
type Parts = NonNullable<Considered["parts"]>;

export type Choice = {
	considered: Considered[];
	why: string;
	/** Set when nothing can take it. */
	refusal: { code: ErrorCode; message: string; retryAt?: string } | null;
};

/**
 * How the parts, each from 0 to 1, add up to a score. The rows add up to 1.
 *
 * - quality: how often this model does this kind of work well, for this person. See `prior` and `quality()`.
 * - cost: 1 at a hundredth of a cent or less, 0 at a dollar, by ratio: ten times the price is always 0.25 less.
 * - speed: 1 for an answer at once, 0.5 for one that takes 15 seconds.
 * - quota: 0.7 with nothing special; less as a quota runs out, more so for light work; up to 1 when some would be lost.
 * - sticky: 1 for the model this conversation is already with.
 */
export const weights: Record<Mode, Record<keyof Parts, number>> = {
	auto: { quality: 0.5, cost: 0.2, speed: 0.08, quota: 0.17, sticky: 0.05 },
	best: { quality: 0.82, cost: 0.02, speed: 0.04, quota: 0.07, sticky: 0.05 },
	thrifty: { quality: 0.27, cost: 0.5, speed: 0.05, quota: 0.13, sticky: 0.05 },
	local: { quality: 0.7, cost: 0, speed: 0.25, quota: 0, sticky: 0.05 },
	off: { quality: 0.5, cost: 0.2, speed: 0.08, quota: 0.17, sticky: 0.05 },
};

/**
 * How often a model of each tier is expected to do well before anything is known: our own guesses, not measurements.
 * The first column is for very small models, under 3 billion parameters.
 */
const prior: Record<Kind, [number, number, number, number]> = {
	quick: [0.55, 0.85, 0.88, 0.9],
	writing: [0.35, 0.7, 0.82, 0.88],
	code: [0.15, 0.5, 0.75, 0.88],
	hard: [0.08, 0.3, 0.6, 0.85],
	long: [0.2, 0.55, 0.75, 0.85],
	extract: [0.45, 0.8, 0.87, 0.89],
	agent: [0.1, 0.4, 0.72, 0.87],
};
/** The prior counts as this many answers seen. */
const priorWeight = 8;
/** How much of the uncertainty is explored: a lot when a poor answer costs little, hardly when it costs a lot. */
const explore: Record<Kind, number> = {
	quick: 1,
	extract: 0.8,
	writing: 0.8,
	long: 0.5,
	code: 0.7,
	agent: 0.4,
	hard: 0.2,
};
/** How readily each kind moves to a model with more quota left. */
const light: Record<Kind, number> = {
	quick: 1,
	extract: 0.9,
	writing: 0.8,
	long: 0.6,
	code: 0.45,
	agent: 0.45,
	hard: 0.1,
};
/** Dollars per million tokens to assume when a price isn't known, by tier. */
const guess = [
	[0.5, 2],
	[3, 15],
	[10, 50],
] as const;

const verySmall = (model: Model) => {
	const billions = /(?:^|[-_:\s])(\d+(?:\.\d+)?)b(?![a-z])/i.exec(model.name)?.[1];
	return billions !== undefined && Number(billions) < 3;
};

/** The dollars this request is expected to cost, with what is still cached for this conversation priced as cached. */
export function expectedCost(facts: Pick<Facts, "needs" | "last">, model: Model): number {
	const { input, output, cacheRead } = ratesFor(model, facts.needs.context);
	const [guessIn, guessOut] = model.local ? [0, 0] : guess[model.tier - 1]!;
	const cached = facts.last?.model === model.id ? Math.min(facts.last.cached, facts.needs.context) : 0;
	const full = input ?? guessIn;
	const written = Math.min(facts.needs.output, model.maxOutput ?? Number.POSITIVE_INFINITY);
	return (
		((facts.needs.context - cached) * full + cached * (cacheRead ?? full) + written * (output ?? guessOut)) /
		1e6
	);
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The normal distribution's quantile. Acklam's approximation, good to nine digits. */
function normal(p: number): number {
	const x = Math.min(1 - 1e-9, Math.max(1e-9, p));
	const tail = (q: number) =>
		(((((-7.784894002430293e-3 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) *
			q +
			4.374664141464968) *
			q +
			2.938163982698783) /
		((((7.784695709041462e-3 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q +
			1);
	if (x < 0.02425) return tail(Math.sqrt(-2 * Math.log(x)));
	if (x > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - x)));
	const q = x - 0.5;
	const r = q * q;
	return (
		((((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r -
			30.66479806614716) *
			r +
			2.506628277459239) *
			q) /
		(((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r -
			13.28068155288572) *
			r +
			1)
	);
}

/**
 * Mean and draw of the Beta distribution of how often this model does this kind well. The draw uses a normal of the
 * same mean and spread, which needs one random number and is close enough at these counts.
 */
function quality(facts: Facts, model: Candidate) {
	const expected = prior[facts.kind][verySmall(model) ? 0 : model.tier]!;
	const good = expected * priorWeight + model.stats.good;
	const all = priorWeight + model.stats.good + model.stats.bad;
	const mean = good / all;
	const spread = Math.sqrt((mean * (1 - mean)) / (all + 1));
	const drawn = facts.wanted ? mean : clamp(mean + explore[facts.kind] * spread * normal(facts.random()));
	return { mean, drawn };
}

function partsOf(facts: Facts, model: Candidate): Parts & { mean: number } {
	const { mean, drawn } = quality(facts, model);
	const { firstMs, perSecond } = model.speed;
	const seconds =
		(firstMs ?? 1_500) / 1_000 + Math.min(facts.needs.output, 1_000) / (perSecond ?? (model.local ? 25 : 60));
	const { pressure, spare } = model.quota;
	return {
		mean,
		quality: drawn,
		cost: clamp(1 - Math.log10(Math.max(expectedCost(facts, model), 1e-4) / 1e-4) / 4),
		speed: clamp(1 / (1 + seconds / 15)),
		// Pressure also bites for hard work once almost nothing is left.
		quota: spare
			? 0.7 + 0.1 * model.tier
			: 0.7 * (1 - clamp(pressure) * Math.max(light[facts.kind], clamp(pressure) ** 6 * 0.5)),
		sticky: +(facts.last?.model === model.id),
	};
}

const clock = (iso: string) =>
	new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
const thousands = (tokens: number) => `${Math.round(tokens / 1000).toLocaleString("en-US")}k`;

type Reason = { text: string; code?: ErrorCode; retryAt?: string; resting?: true };

/** Why this model can't take the request, or null. The first reason is the one to fix first. */
function ruledOut(facts: Facts, model: Candidate, floor: number): Reason | null {
	const { needs, wanted } = facts;
	const named = wanted === model.id;
	const provider = model.provider_;
	if (needs.private && !model.local)
		return { text: "It runs in the cloud, and this has to stay on this machine." };
	if (facts.mode === "local" && !model.local)
		return { text: "It runs in the cloud, and the mode is Local only. Switch the mode to use it." };
	if (!provider.enabled) return { text: `${provider.name} is turned off. Turn it on on the Models page.` };
	if (!model.enabled) return { text: "It is turned off. Turn it on on the Models page." };
	if (provider.needsKey && !provider.hasKey)
		return { text: `${provider.name} has no key yet. Add it on the Models page.` };
	if (provider.health === "bad_key")
		return { text: `${provider.name} refused the key. Check it on the Models page.`, code: "auth" };
	if (needs.images && !model.images) return { text: "It can't see images." };
	if (needs.tools && !model.tools) return { text: "It can't use tools." };
	const room = needs.context + Math.min(needs.output, model.maxOutput ?? needs.output);
	if (room > model.context)
		return {
			text: `This needs room for about ${thousands(room)} tokens, and it holds ${thousands(model.context)}.`,
			code: "too_long",
		};
	if (model.quota.out)
		return { text: model.quota.out, code: "quota", retryAt: model.quota.resetsAt ?? undefined };
	// What follows is our own preference, so a person who names the model gets it.
	if (named) return null;
	if (facts.avoid.includes(model.id)) return { text: "It was already tried for this." };
	if (model.tier < floor)
		return { text: "A smaller model already failed at this, so it takes a more capable one." };
	if (provider.health === "down")
		return {
			text: `${provider.name} isn't answering${model.local ? ". Is it running?" : " at the moment."}`,
			resting: true,
		};
	if (model.restUntil && model.restUntil > facts.now)
		return { text: `It failed just now, and gets a rest until ${clock(model.restUntil)}.`, resting: true };
	return null;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
/** Decisions are kept with every request, so they stay small. */
const keep = 40;

/**
 * Ranks the models for a request: best first, the ones that can't take it last, with the reason in `out`.
 * Pure: the same facts and the same random numbers give the same choice.
 */
export function choose(facts: Facts): Choice {
	const refuse = (considered: Considered[], message: string, reason?: Partial<Reason>): Choice => ({
		considered,
		why: message,
		refusal: { code: reason?.code ?? "no_model", message, retryAt: reason?.retryAt },
	});
	// A limit's own sentence already says whose it is.
	const cannot = (label: string, reason: Reason) =>
		reason.code === "quota" ? reason.text : `${label} can't take this. ${reason.text}`;
	if (facts.wanted) {
		const model = facts.models.find((one) => one.id === facts.wanted);
		const reason: Reason | null = model
			? ruledOut(facts, model, 0)
			: { text: "It isn't on the Models page any more. Pick another." };
		if (model && !reason) {
			const { score, parts } = scored(facts, model);
			return {
				considered: [{ model: model.id, score, parts }],
				why: "You asked for it by name.",
				refusal: null,
			};
		}
		const out: Considered = { model: facts.wanted, score: 0, out: reason!.text };
		if (!facts.fallback || facts.mode === "off")
			return refuse([out], cannot(model?.label ?? facts.wanted, reason!), reason!);
		const instead = choose({ ...facts, wanted: null, avoid: [...facts.avoid, facts.wanted] });
		return {
			...instead,
			considered: [...instead.considered.filter((one) => one.model !== facts.wanted), out],
			why: `${model?.label ?? facts.wanted} can't take this: ${lower(reason!.text)} ${instead.why}`,
		};
	}
	if (facts.mode === "off")
		return refuse(
			[],
			"The mode is Off, so nothing is picked for you. Choose a model, or switch the mode to Auto.",
		);
	if (!facts.models.length) return refuse([], "There is no model yet. Add one on the Models page.");

	const on = facts.models.filter((model) => model.enabled && model.provider_.enabled);
	let judged = on.map((model) => ({ model, reason: ruledOut(facts, model, 0) }));
	// The floor can't be higher than the best that could take this at all.
	const reachable = judged.filter((one) => !one.reason).map((one) => one.model.tier);
	const floor = Math.min(facts.floor, Math.max(0, ...reachable));
	if (floor > 1) judged = on.map((model) => ({ model, reason: ruledOut(facts, model, floor) }));
	// Better to try a model that failed a minute ago than to give up without trying.
	if (judged.every((one) => one.reason))
		judged = judged.map((one) => (one.reason?.resting ? { ...one, reason: null } : one));

	const usable = judged
		.filter((one) => !one.reason)
		.map(({ model }) => ({ model, ...scored(facts, model) }))
		.sort((a, b) => b.score - a.score || (a.model.id < b.model.id ? -1 : 1));
	const outs = judged.filter((one) => one.reason);
	const chosen = usable.findIndex((one) => one.model.id === facts.pick);
	if (chosen > 0) usable.unshift(...usable.splice(chosen, 1));
	const considered: Considered[] = [
		...usable.map(({ model, score, parts }) => ({ model: model.id, score, parts })),
		...outs.map(({ model, reason }) => ({ model: model.id, score: 0, out: reason!.text })),
	].slice(0, keep);
	if (!usable.length) {
		if (!on.length) return refuse(considered, "Every model is turned off. Turn one on on the Models page.");
		if (facts.needs.private && !on.some((model) => model.local))
			return refuse(
				considered,
				"This has to stay on this machine, and there is no local model yet. Add one on the Models page.",
			);
		if (facts.mode === "local" && !on.some((model) => model.local))
			return refuse(
				considered,
				"The mode is Local only, and there is no local model yet. Add one, or switch the mode.",
			);
		// A limit passes by itself, so it is the answer when there is one: the first to have room again.
		const limited = outs
			.map((one) => one.reason!)
			.filter((reason) => reason.code === "quota")
			.sort((a, b) => (a.retryAt ?? "~").localeCompare(b.retryAt ?? "~"))[0];
		if (limited) return refuse(considered, limited.text, limited);
		const first = outs[0]!;
		const reason = first.reason!;
		if (outs.every((one) => one.reason!.text === reason.text))
			return refuse(considered, cannot(first.model.label, reason), reason);
		// The one that came closest, so that what it says is worth doing: not the cloud model when it has to stay here.
		const allowed = outs.filter((one) => one.model.local || !(facts.needs.private || facts.mode === "local"));
		const near = allowed.find((one) => one.reason!.code === "too_long") ?? allowed[0] ?? first;
		return refuse(
			considered,
			`None of your ${outs.length} models can take this. ${near.model.label}: ${lower(near.reason!.text)}`,
			near.reason!,
		);
	}
	return { considered, why: explain(facts, usable, outs), refusal: null };
}

const lower = (text: string) =>
	/^(?:It|This|A) /.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;

function scored(facts: Facts, model: Candidate) {
	const { mean, ...parts } = partsOf(facts, model);
	const weight = weights[facts.mode];
	const total = (values: Parts) =>
		(Object.keys(weight) as (keyof Parts)[]).reduce((sum, key) => sum + weight[key] * values[key], 0);
	return {
		score: round(total(parts)),
		/** The score without exploring. */
		steady: total({ ...parts, quality: mean }),
		parts: Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, round(value)])) as Parts,
	};
}

type Scored = { model: Candidate; score: number; steady: number; parts: Parts };

const work: Record<Kind, string> = {
	quick: "quick questions",
	writing: "writing",
	code: "code",
	hard: "hard reasoning",
	long: "long reading",
	extract: "extraction",
	agent: "agent work",
};

/** The one or two things that decided it, compared with the runner-up. */
function explain(
	facts: Facts,
	usable: Scored[],
	outs: { model: Candidate; reason: Reason | null }[],
): string {
	const [first, second] = usable as [Scored, Scored | undefined];
	const kind = work[facts.kind];
	if (first.model.id === facts.pick) return `You chose it for ${kind}.`;
	const kept = outs.find((one) => one.model.id === facts.pick);
	// The person's own choice was passed over, which they should hear before anything else.
	if (kept)
		return `${kept.model.label}, your choice for ${kind}, can't take this: ${lower(kept.reason!.text)} ${explain({ ...facts, pick: null }, usable, [])}`;
	if (!second)
		return facts.models.length === 1
			? "It is the only model you have."
			: `It is the only one that can take this now${facts.needs.private ? " on this machine" : ""}.`;
	const seen = first.model.stats.good + first.model.stats.bad;
	if (Math.max(...usable.map((one) => one.steady)) - first.steady > 0.005)
		return `Trying it on ${kind} to see how it does; it is a close call.`;
	const weight = weights[facts.mode];
	const lead = (key: keyof Parts) => weight[key] * (first.parts[key] - second.parts[key]);
	const pressed =
		second.model.quota.pressure > 0.3 && first.model.quota.pressure < second.model.quota.pressure;
	const phrase: Record<keyof Parts, string> = {
		quality: seen >= 5 ? `does best at ${kind} for you` : `is expected to do best at ${kind}`,
		cost: first.model.local ? "costs nothing to run" : `costs less than ${second.model.label}`,
		speed: "answers sooner",
		quota: first.model.quota.spare
			? "has quota left that would be lost at the reset"
			: pressed
				? `saves ${second.model.label}'s quota, which is running low`
				: "has more quota left",
		sticky: "is already in this conversation",
	};
	const reasons = (Object.keys(phrase) as (keyof Parts)[])
		.map((key) => ({ key, by: lead(key) }))
		// Until both were timed, speed is a guess, and not a reason to give.
		.filter((one) => one.key !== "speed" || (first.model.speed.perSecond && second.model.speed.perSecond))
		.filter((one) => one.by > 0.004)
		.sort((a, b) => b.by - a.by)
		.slice(0, 2)
		.map((one) => phrase[one.key]);
	if (!reasons.length) return `About as good as ${second.model.label} for ${kind}.`;
	return `It ${reasons.join(" and ")}.`;
}
