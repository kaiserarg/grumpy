import type { Hub } from "../../src/server/hub.ts";
import { addQuota, reported } from "../../src/server/quota/quotas.ts";
import type { Decision } from "../../src/shared/llm.ts";
import { NewQuota } from "../../src/shared/quota.ts";

/** Two months of requests up to a few hours ago, the same whatever the day, with a plan's use beside them, and three limits. */
export function usage(hub: Hub) {
	let last = 7;
	const random = () => {
		last = (last * 48271) % 2147483647;
		return last / 2147483647;
	};
	const add = (row: Record<string, string | number | null>) =>
		hub.db.run(
			`INSERT INTO ledger (${Object.keys(row).join()}) VALUES (${Object.keys(row)
				.map(() => "?")
				.join()})`,
			...Object.values(row),
		);
	const models = [
		["anthropic/claude-opus-5-6", 4, 20],
		["anthropic/claude-haiku-5-5", 0.1, 0.5],
		["openrouter/deepseek/deepseek-v4.1-flash", 0.1, 0.4],
		["ollama/qwen3:1.7b", 0, 0],
	] as const;
	hub.db.tx(() => {
		// One whose price nobody knows. First, so that it isn't the model used last.
		const asked = { who_type: "chat", who_id: "1", kind: "quick", mode: "auto", status: "ok" };
		const ago = (minutes: number) => new Date(hub.now().getTime() - minutes * 60_000).toISOString();
		add({
			...asked,
			at: ago(320),
			model: "work/small-1",
			provider: "work",
			input: 900,
			output: 210,
			unpriced: 1,
		});
		for (let minutes = 60 * 24 * 60; minutes > 330; minutes -= 40 + random() * 160) {
			const at = new Date(hub.now().getTime() - minutes * 60_000).toISOString();
			const plan = random() < 0.3;
			const [model, dear, dearer] = models[plan ? 0 : Math.floor(random() ** 1.4 * models.length)]!;
			const [input, output] = [
				Math.round(200 + random() ** 3 * 30_000),
				Math.round(50 + random() ** 2 * 4000),
			];
			const failed = !plan && random() < 0.04;
			add({
				at,
				source: plan ? "claude-code" : "hub",
				source_ref: plan ? `seed-${minutes}` : null,
				model,
				provider: model.split("/")[0]!,
				who_type: plan || random() < 0.4 ? "task" : "chat",
				who_id: "1",
				kind: plan ? null : ["quick", "code", "writing", "agent"][Math.floor(random() * 4)]!,
				mode: "auto",
				input: failed ? 0 : input,
				output: failed ? 0 : output,
				cache_read: failed ? 0 : Math.round(input * random() * 4),
				cost: failed ? 0 : (input * dear + output * dearer) / 1e6,
				paid: +(!plan && dear > 0),
				first_ms: failed ? null : Math.round(200 + random() * 900),
				total_ms: Math.round(900 + output * 14),
				status: failed ? "error" : "ok",
				error: failed ? "Overloaded. The provider asked to try again later." : null,
				decision:
					plan || failed
						? null
						: JSON.stringify({
								id: `seed-${minutes}`,
								kind: "code",
								mode: "auto",
								chosen: model,
								why: "Best at code for you, and there is plenty left this month.",
								considered: models
									.map(([id], i) =>
										i === 3
											? { model: id, score: 0, out: "It reads 40,000 tokens at most, and this needs 61,000." }
											: {
													model: id,
													score: id === model ? 0.82 : 0.6 - i * 0.1,
													parts: {
														quality: 0.9 - i * 0.2,
														cost: 0.2 + i * 0.3,
														speed: 0.6,
														quota: 1,
														sticky: id === model ? 1 : 0,
													},
												},
									)
									.sort((a, b) => b.score - a.score),
							} satisfies Decision),
			});
		}
	});
	hub.db.set("logs", { "claude-code": true });
	const limit = (quota: NewQuota) => addQuota(hub, NewQuota.parse(quota));
	limit({ label: "Budget", scope: { type: "all" }, unit: "dollars", amount: 40, span: "month" });
	limit({
		scope: { type: "provider", id: "openrouter" },
		unit: "requests",
		amount: 60,
		span: "day",
		hard: false,
	});
	limit({
		label: "Claude, week",
		scope: { type: "source", id: "claude-code" },
		unit: "tokens",
		amount: 180_000,
		span: "week",
		resetsAt: new Date(hub.now().getTime() + 60 * 3_600_000).toISOString(),
	});
	const reset = new Date(hub.now().getTime() + 40_000).toISOString();
	reported(hub, "anthropic", "anthropic/claude-opus-5-6", [
		{ unit: "requests", amount: 50, left: 48, reset, span: "minute" },
		{ unit: "tokens", amount: 400_000, left: 391_000, reset, span: "minute" },
	]);
}
