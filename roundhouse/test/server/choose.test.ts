import { expect, test } from "vitest";
import { choose, expectedCost, type Facts, weights } from "../../src/server/router/choose.ts";
import { Kind, Mode } from "../../src/shared/llm.ts";

type Candidate = Facts["models"][number];
const model = (id: string, tier: 1 | 2 | 3, more: Partial<Candidate> = {}): Candidate => {
	const local = more.local ?? id.startsWith("home/");
	const [input, output] = local
		? [0, 0]
		: (
				[
					[1, 5],
					[3, 15],
					[5, 25],
				] as const
			)[tier - 1]!;
	return {
		id,
		provider: id.split("/")[0]!,
		name: id.split("/")[1]!,
		label: id.split("/")[1]!,
		context: 200_000,
		maxOutput: 32_000,
		images: true,
		tools: true,
		thinking: false,
		price: { input, output, cacheRead: input / 10, cacheWrite: input * 1.25 },
		tier,
		local,
		enabled: true,
		edited: false,
		provider_: { enabled: true, health: "ok", hasKey: true, needsKey: true, name: id.split("/")[0]! },
		stats: { good: 0, bad: 0 },
		speed: { firstMs: null, perSecond: null },
		quota: { pressure: 0, spare: false, out: null },
		restUntil: null,
		...more,
	};
};
const facts = (models: Candidate[], more: Partial<Facts> = {}): Facts => ({
	kind: "code",
	mode: "auto",
	wanted: null,
	fallback: false,
	avoid: [],
	floor: 0,
	needs: { context: 1_000, output: 1_000, images: false, tools: false, private: false },
	last: null,
	models,
	now: "2026-01-05T12:00:00.000Z",
	random: () => 0.5,
	...more,
});
const small = model("cloud/small", 1);
const middle = model("cloud/middle", 2);
const large = model("cloud/large", 3);
const home = model("home/qwen-8b", 1);
const all = [small, middle, large, home];
const picked = (input: Facts) => {
	const { considered, refusal } = choose(input);
	return refusal ? null : considered[0]!.model;
};
const outOf = (input: Facts, id: string) => choose(input).considered.find((one) => one.model === id)?.out;

test("weights add up to 1", () => {
	for (const row of Object.values(weights))
		expect(Object.values(row).reduce((sum, value) => sum + value)).toBeCloseTo(1);
});

test("hard work goes to the capable model, small talk to a cheap one", () => {
	expect(picked(facts(all, { kind: "hard" }))).toBe("cloud/large");
	expect(picked(facts(all, { kind: "code" }))).toBe("cloud/large");
	expect(["cloud/small", "home/qwen-8b"]).toContain(picked(facts(all, { kind: "quick" })));
	expect(picked(facts(all, { kind: "code", mode: "thrifty" }))).toBe("home/qwen-8b");
	expect(picked(facts(all, { kind: "quick", mode: "best" }))).toBe("cloud/large");
	expect(picked(facts(all, { kind: "hard", mode: "local" }))).toBe("home/qwen-8b");
	// Free, but too small to be trusted with it.
	expect(picked(facts([small, model("home/qwen3-0.6b", 1)], { kind: "code" }))).toBe("cloud/small");
});

test("what doesn't fit is ruled out, with something to do about it", () => {
	const one = (more: Partial<Candidate>, needs: Partial<Facts["needs"]> = {}) => {
		const bad = model("cloud/bad", 3, more);
		return outOf(facts([bad, home], { needs: { ...facts([]).needs, ...needs } }), "cloud/bad");
	};
	expect(one({ images: false }, { images: true })).toMatch(/can't see images/);
	expect(one({ tools: false }, { tools: true })).toMatch(/can't use tools/);
	expect(one({ context: 8_000 }, { context: 9_000 })).toBe(
		"This needs room for about 10k tokens, and it holds 8k.",
	);
	expect(one({ provider_: { ...large.provider_, hasKey: false } })).toMatch(/no key yet/);
	expect(one({ provider_: { ...large.provider_, health: "bad_key" } })).toMatch(/refused the key/);
	expect(one({ provider_: { ...large.provider_, health: "down" } })).toMatch(/isn't answering/);
	expect(one({ quota: { pressure: 1, spare: false, out: "This week's $5 is used up." } })).toBe(
		"This week's $5 is used up.",
	);
	expect(one({ restUntil: "2026-01-05T12:05:00.000Z" })).toMatch(/rest until/);
	expect(one({ restUntil: "2026-01-05T11:59:00.000Z" })).toBeUndefined();
});

/** A small generator, so a failure can be run again. */
function random(seed: number) {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

test("private never leaves the machine, whatever else is set", () => {
	let chose = 0;
	for (let seed = 0; seed < 5_000; seed++) {
		const next = random(seed);
		const some = <T>(values: readonly T[]) => values[Math.floor(next() * values.length)]!;
		const yes = (chance = 0.5) => next() < chance;
		const models = Array.from({ length: Math.floor(next() * 7) }, (_, index) =>
			model(`${yes() ? "home" : "cloud"}/${index}`, some([1, 2, 3] as const), {
				enabled: yes(0.8),
				images: yes(),
				tools: yes(),
				context: some([4_000, 200_000]),
				stats: { good: next() * 50, bad: next() * 50 },
				quota: { pressure: next(), spare: yes(), out: yes(0.2) ? "Used up." : null },
				restUntil: yes(0.3) ? "2026-01-05T13:00:00.000Z" : null,
				provider_: {
					enabled: yes(0.8),
					health: some(["unknown", "ok", "down", "bad_key"] as const),
					hasKey: yes(),
					needsKey: yes(),
					name: "p",
				},
			}),
		);
		const input = facts(models, {
			kind: some(Kind.options),
			mode: some(Mode.options),
			wanted: yes(0.4) && models.length ? some(models).id : null,
			fallback: yes(),
			avoid: models.filter(() => yes(0.2)).map((one) => one.id),
			floor: some([0, 1, 2, 3, 4]),
			needs: { context: next() * 9_000, output: 500, images: yes(0.2), tools: yes(0.3), private: true },
			last: models.length ? { model: some(models).id, cached: next() * 9_000 } : null,
			random: next,
		});
		// Dispatch tries every model without `out`, so all of them have to be local, not only the first.
		const usable = choose(input).considered.filter((one) => !one.out);
		const cloud = usable.filter((one) => !models.find((other) => other.id === one.model)!.local);
		expect(cloud, `seed ${seed}`).toEqual([]);
		if (usable.length) chose++;
		if (input.mode === "off" || !input.fallback)
			if (input.wanted) expect(usable.every((one) => one.model === input.wanted)).toBe(true);
	}
	// Otherwise the test proves nothing.
	expect(chose).toBeGreaterThan(500);
});

test("a model asked for by name is used or refused, never swapped", () => {
	expect(picked(facts(all, { wanted: "cloud/small", kind: "hard" }))).toBe("cloud/small");
	const blind = model("cloud/blind", 2, { images: false });
	const input = facts([blind, large], {
		wanted: "cloud/blind",
		needs: { ...facts([]).needs, images: true },
	});
	expect(choose(input).refusal?.message).toBe("blind can't take this. It can't see images.");
	const other = choose({ ...input, fallback: true });
	expect(other.considered[0]!.model).toBe("cloud/large");
	expect(other.why).toMatch(/^blind can't take this: it can't see images\./);
	expect(choose({ ...input, fallback: true, mode: "off" }).refusal).toBeTruthy();
	expect(choose(facts(all, { wanted: "cloud/gone" })).refusal?.message).toMatch(/isn't on the Models page/);
	// A rest or an earlier try is our own preference, not a reason to refuse someone.
	const tired = model("cloud/tired", 2, { restUntil: "2026-01-05T13:00:00.000Z" });
	expect(picked(facts([tired], { wanted: "cloud/tired", avoid: ["cloud/tired"] }))).toBe("cloud/tired");
	expect(choose(facts(all, { mode: "off" })).refusal?.message).toMatch(/mode is Off/);
});

test("explores without a name, and never with one", () => {
	const twins = [model("cloud/a", 2), model("cloud/b", 2)];
	const next = random(1);
	const seen = new Set(
		Array.from({ length: 50 }, () => picked(facts(twins, { kind: "quick", random: next }))),
	);
	expect(seen.size).toBe(2);
	const never = () => {
		throw new Error("drew a random number");
	};
	expect(picked(facts(twins, { wanted: "cloud/a", random: never }))).toBe("cloud/a");
});

test("staying is priced with what is cached, so a long conversation doesn't hop", () => {
	const long = { ...facts([]).needs, context: 150_000 };
	const a = model("cloud/a", 2);
	const b = model("cloud/b", 2, { price: { input: 2.5, output: 12, cacheRead: 0.25, cacheWrite: 3 } });
	const last = { model: "cloud/a", cached: 149_000 };
	// 1,000 fresh at $3, 149,000 cached at $0.30, 1,000 written at $15.
	expect(expectedCost({ needs: long, last }, a)).toBeCloseTo(0.003 + 0.0447 + 0.015, 6);
	expect(expectedCost({ needs: long, last }, b)).toBeCloseTo(0.375 + 0.012, 6);
	// A cache can't be larger than what is sent.
	expect(expectedCost({ needs: { ...long, context: 100 }, last }, a)).toBeCloseTo(0.00003 + 0.015, 6);
	const cheaper = facts([a, b], { mode: "thrifty", needs: long });
	expect(picked(cheaper)).toBe("cloud/b");
	expect(picked({ ...cheaper, last })).toBe("cloud/a");
});

test("quota pressure moves light work first, and spare quota brings the better model", () => {
	const pressed = (pressure: number) => [
		model("claude/large", 3, { quota: { pressure, spare: false, out: null } }),
		model("other/middle", 2),
	];
	const at = (pressure: number, kind: "writing" | "hard") => picked(facts(pressed(pressure), { kind }));
	expect(at(0, "writing")).toBe("claude/large");
	expect(at(0.6, "writing")).toBe("other/middle");
	expect(at(0.6, "hard")).toBe("claude/large");
	expect(choose(facts(pressed(0.9), { kind: "writing" })).why).toMatch(/saves large's quota/);
	const quick = (spare: boolean) =>
		picked(
			facts([small, model("claude/large", 3, { quota: { pressure: 0, spare, out: null } })], {
				kind: "quick",
			}),
		);
	expect(quick(false)).toBe("cloud/small");
	expect(quick(true)).toBe("claude/large");
});

test("claims nothing about speed that wasn't measured", () => {
	const timed = (id: string, perSecond: number) => model(id, 2, { speed: { firstMs: 300, perSecond } });
	const why = (models: Candidate[]) => choose(facts(models)).why;
	expect(why([timed("cloud/a", 200), timed("cloud/b", 10)])).toBe("It answers sooner.");
	expect(why([timed("cloud/a", 200), model("cloud/b", 2)])).not.toMatch(/sooner/);
});

test("moving up a tier takes the next one up, or the highest there is", () => {
	expect(picked(facts(all, { kind: "quick", floor: 2 }))).toBe("cloud/middle");
	expect(picked(facts([small, middle], { floor: 3 }))).toBe("cloud/middle");
	expect(picked(facts(all, { floor: 4, avoid: ["cloud/large"] }))).toBe("cloud/middle");
});

test("when everything is resting, trying beats giving up", () => {
	const tired = model("cloud/tired", 2, { restUntil: "2026-01-05T13:00:00.000Z" });
	expect(picked(facts([tired]))).toBe("cloud/tired");
	expect(picked(facts([tired, small]))).toBe("cloud/small");
});

test("says what to do when nothing can take it", () => {
	const refusal = (input: Facts) => choose(input).refusal!;
	const needs = facts([]).needs;
	expect(refusal(facts([])).message).toMatch(/Add one on the Models page/);
	expect(refusal(facts([small, large], { needs: { ...needs, private: true } })).message).toMatch(
		/no local model/,
	);
	expect(refusal(facts([small, large], { mode: "local" })).message).toMatch(/mode is Local only/);
	const tight = model("home/tight", 1, { context: 4_096 });
	expect(
		refusal(facts([large, tight], { needs: { ...needs, context: 20_000, private: true } })),
	).toMatchObject({
		code: "too_long",
		message:
			"None of your 2 models can take this. tight: this needs room for about 21k tokens, and it holds 4k.",
	});
	const spent = { quota: { pressure: 1, spare: false, out: "Today's $2 is used up until 00:00." } };
	expect(refusal(facts([model("a/a", 1, spent), model("a/b", 2, spent)]))).toEqual({
		code: "quota",
		message: "Today's $2 is used up until 00:00.",
	});
});

/** Shares of the last 200 of 1,000 requests that went to the best model, and good answers lost, over 40 runs. */
function simulate(kind: Facts["kind"], truth: Record<string, number>) {
	const ids = Object.keys(truth);
	const top = Math.max(...Object.values(truth));
	let best = 0;
	let lost = 0;
	const runs = 40;
	for (let seed = 1; seed <= runs; seed++) {
		const next = random(seed * 7_919);
		const stats = ids.map(() => ({ good: 0, bad: 0 }));
		for (let at = 0; at < 1_000; at++) {
			// The same price, so that only learning decides.
			const models = ids.map((id, index) =>
				model(id, (index + 1) as 1 | 2 | 3, { price: middle.price, stats: { ...stats[index]! } }),
			);
			const index = ids.indexOf(picked(facts(models, { kind, random: next }))!);
			const rate = truth[ids[index]!]!;
			if (next() < rate) stats[index]!.good++;
			else stats[index]!.bad++;
			lost += top - rate;
			if (at >= 800 && rate === top) best++;
		}
	}
	return { best: best / runs / 200, lost: lost / runs };
}

test("learns who is good at what: 1,000 requests with known rates", () => {
	// The prior expects the large one to be best. Here the middle one is.
	const middleBest = simulate("code", { "x/small": 0.45, "x/middle": 0.9, "x/large": 0.6 });
	expect(middleBest.best).toBeGreaterThan(0.95);
	// Always taking the large one would lose 300.
	expect(middleBest.lost).toBeLessThan(20);
	const priorRight = simulate("code", { "x/small": 0.5, "x/middle": 0.75, "x/large": 0.88 });
	expect(priorRight.best).toBeGreaterThan(0.95);
	// The slowest case: the model expected to be worst is the best, and the others are fine too.
	const smallBest = simulate("code", { "x/small": 0.95, "x/middle": 0.75, "x/large": 0.8 });
	expect(smallBest.best).toBeGreaterThan(0.7);
	// For hard reasoning that is never found out, on purpose: trying a small model on it costs too much.
	const hard = simulate("hard", { "x/small": 0.95, "x/middle": 0.75, "x/large": 0.8 });
	expect(hard.best).toBeLessThan(0.1);
});
