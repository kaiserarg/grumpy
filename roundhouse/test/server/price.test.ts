// Numbers from the providers' own price pages, read on 25 December 2026.
import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { anthropicUsage } from "../../src/server/providers/anthropic.ts";
import { chatUsage, responsesUsage } from "../../src/server/providers/calls.ts";
import { addQuota, quotas } from "../../src/server/quota/quotas.ts";
import { requests, totals } from "../../src/server/quota/report.ts";
import type { Usage } from "../../src/shared/llm.ts";
import type { Model } from "../../src/shared/model.ts";
import { costOf, ratesFor } from "../../src/shared/price.ts";
import { NewQuota } from "../../src/shared/quota.ts";
import { addModel, collect, testHub, user } from "./helpers.ts";

const haiku = {
	price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
	longPrice: [{ over: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
};
const opus = { price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } };
const usage = (more: Partial<Usage> = {}): Usage => ({
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	...more,
});
const dollars = (model: Pick<Model, "price" | "longPrice">, more: Partial<Usage>) =>
	costOf(model, usage(more)).cost;

test("a long prompt raises the price of the whole request, and cached tokens make it long too", () => {
	expect(dollars(haiku, { input: 100_000, output: 1000 })).toBeCloseTo(0.0105, 10);
	expect(dollars(haiku, { input: 100_001, output: 1000 })).toBeCloseTo(0.0525005, 10);
	expect(dollars(haiku, { input: 1, cacheRead: 90_000, cacheWrite: 10_000 })).toBeCloseTo(
		(0.5 + 90_000 * 0.05 + 10_000 * 0.625) / 1e6,
		12,
	);
	// A long price that names no cache price isn't cheaper for it than the short one was.
	const gemini = {
		price: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0.375 },
		longPrice: [
			{ over: 400_000, input: 8, output: null, cacheRead: null, cacheWrite: null },
			{ over: 200_000, input: 4, output: 18, cacheRead: 0.4, cacheWrite: null },
		],
	};
	expect(dollars(gemini, { cacheWrite: 200_001 })).toBeCloseTo(0.800004, 10);
	expect(ratesFor(gemini, 500_000)).toMatchObject({ input: 8, output: 12 });
});

test("OpenAI's own example of cached, 30-minute and 12-hour tokens, and its service tiers", () => {
	const told = {
		input_tokens: 12_000,
		output_tokens: 0,
		input_tokens_details: {
			cached_tokens: 4000,
			cache_write_tokens: 7000,
			cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 },
		},
	};
	const model = { price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } };
	const at = (more: object, name = "gpt-6.1-terra") =>
		costOf(model, responsesUsage(told, { usage: told, ...more }, name)).cost;
	expect(at({})).toBeCloseTo(0.01515, 10);
	expect(at({ service_tier: "default" })).toBeCloseTo(0.01515, 10);
	expect(at({ service_tier: "priority" })).toBeCloseTo(0.0303, 10);
	expect(at({ service_tier: "flex" })).toBeCloseTo(0.007575, 10);
	expect(at({ service_tier: "fast" }, "gpt-5.5")).toBeCloseTo(0.037875, 10);
	const search = (type: string) => ({ type: "web_search_call", action: { type } });
	expect(at({ output: [search("search"), search("open_page"), search("search")] })).toBeCloseTo(0.03515, 10);
});

test("Anthropic: an hour in the cache, fast mode, the US only, and searches", () => {
	const told = {
		input_tokens: 1000,
		output_tokens: 1000,
		cache_read_input_tokens: 10_000,
		cache_creation_input_tokens: 3000,
		cache_creation: { ephemeral_1h_input_tokens: 2000, ephemeral_5m_input_tokens: 1000 },
	};
	const plain = (1000 * 4 + 1000 * 20 + 10_000 * 0.2 + 1000 * 5 + 2000 * 8) / 1e6;
	expect(costOf(opus, anthropicUsage(told)).cost).toBeCloseTo(plain, 10);
	expect(costOf(opus, anthropicUsage({ ...told, speed: "fast", inference_geo: "us" })).cost).toBeCloseTo(
		plain * 2.2,
		10,
	);
	const searched = { ...told, server_tool_use: { web_search_requests: 3 } };
	expect(costOf(opus, anthropicUsage(searched)).cost).toBeCloseTo(plain + 0.03, 10);
	// A log can hold anything.
	expect(anthropicUsage({ input_tokens: "many", cache_creation: 7, output_tokens: -4 })).toEqual(usage());
});

test("thinking is paid for wherever it is counted, and OpenRouter's own charge counts", () => {
	const gemini = { dialect: "gemini", model: "gemini-4-neon" } as const;
	const told = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 1120 };
	expect(chatUsage(told, gemini)).toMatchObject({ input: 100, output: 1020 });
	const router = { dialect: "openrouter", model: "a/b" } as const;
	const details = { cost_details: { upstream_inference_cost: 0.5 } };
	const cost = (more: object, about: Parameters<typeof chatUsage>[1] = router) =>
		dollars(opus, chatUsage({ ...told, ...more }, about));
	expect(cost({ cost: 0.02, ...details })).toBe(0.02);
	expect(cost({ cost: 0.02, is_byok: true, ...details })).toBeCloseTo(0.52, 10);
	// Others may mean something else by it.
	expect(cost({ cost: 7 }, gemini)).toBeCloseTo((100 * 4 + 1020 * 20) / 1e6, 10);
});

test("what isn't known is said, never $0", async () => {
	const none = { input: null, output: null, cacheRead: null, cacheWrite: null };
	expect(costOf({ price: none }, usage({ input: 5 }))).toEqual({ cost: 0, unpriced: true });
	expect(costOf({ price: none }, usage())).toEqual({ cost: 0, unpriced: false });
	expect(costOf({ price: none, local: true }, usage({ input: 5 }))).toEqual({ cost: 0, unpriced: false });
	expect(costOf({ price: { ...none, input: 1 } }, usage({ input: 1e6, output: 1 }))).toEqual({
		cost: 1,
		unpriced: true,
	});

	const { hub } = testHub();
	addModel(hub, "cloud/odd", { price: none });
	const ask = { model: "cloud/odd", messages: [user("hello")], who: { type: "chat" as const, id: "c1" } };
	const { last } = await collect(dispatch(hub, ask));
	expect(last).toMatchObject({ type: "done", cost: 0, unpriced: true });
	expect(totals(hub, "day")).toMatchObject({ paid: 0, requests: 1, unpriced: 1 });
	const budget = { scope: { type: "all" }, unit: "dollars", amount: 5, span: "month" } as const;
	expect(addQuota(hub, NewQuota.parse(budget)).words).toMatch("One request isn't in this");
	// It was unknown then. A price set later doesn't make it look free.
	addModel(hub, "cloud/odd");
	expect(requests(hub, {}, null, 10).rows[0]).toMatchObject({ cost: 0, unpriced: true });
	hub.db.run("DELETE FROM ledger");
	expect(totals(hub, "day")).toMatchObject({ requests: 0, unpriced: 0 });
	expect(quotas(hub)[0]!.words).not.toMatch("isn't in this");
});

test("more tokens never cost less, whatever the prices", () => {
	let seed = 7;
	const next = (below: number) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return seed % below;
	};
	for (let round = 0; round < 2000; round++) {
		const input = 1 + next(100);
		const output = input * (1 + next(6));
		// Providers never charge less for a longer prompt, a write less than plain input, or a read more than it.
		const price = (times: number) => ({
			input: input * times,
			output: output * times,
			cacheRead: next(3) ? (input * times) / 10 : null,
			cacheWrite: next(3) ? input * times * 1.25 : null,
		});
		const short = price(1);
		const model = { price: short, longPrice: [{ over: next(1000), ...price(2) }] };
		const used = usage({ input: next(900), output: next(900), cacheRead: next(900), cacheWrite: next(900) });
		const field = (["input", "output", "cacheRead", "cacheWrite"] as const)[next(4)]!;
		const more = { ...used, [field]: used[field] + 1 + next(500) };
		expect(costOf(model, more).cost).toBeGreaterThanOrEqual(costOf(model, used).cost);
	}
});
