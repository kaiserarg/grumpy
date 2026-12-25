import { addApp } from "../../src/server/gateway/keys.ts";
import type { Hub } from "../../src/server/hub.ts";
import { addKnown } from "../../src/server/providers/health.ts";
import { editModel, saveModel } from "../../src/server/providers/models.ts";
import { addQuota, reported } from "../../src/server/quota/quotas.ts";
import type { Decision } from "../../src/shared/llm.ts";
import { NewQuota } from "../../src/shared/quota.ts";

/** What the browser tests and screenshots start with. Add to it for your page; keep what is there. */
export function seed(hub: Hub) {
	const provider = (id: string, name: string, local: number) =>
		hub.db.run(
			"INSERT INTO providers (id, name, protocol, base_url, local, needs_key, health) VALUES (?, ?, 'openai', 'http://127.0.0.1:1', ?, 0, 'ok')",
			id,
			name,
			local,
		);
	provider("anthropic", "Anthropic", 0);
	provider("openrouter", "OpenRouter", 0);
	provider("ollama", "Ollama", 1);
	const model = (id: string, label: string, tier: number, input: number, output: number, context: number) =>
		saveModel(hub, {
			id,
			provider: id.split("/")[0]!,
			name: id.split("/").slice(1).join("/"),
			label,
			context,
			maxOutput: 32_000,
			images: tier > 1,
			tools: true,
			thinking: tier > 1,
			price: { input, output, cacheRead: input / 10, cacheWrite: input * 1.25 },
			tier,
			enabled: true,
			edited: false,
		});
	model("anthropic/claude-opus-5-6", "Claude Opus 5.6", 3, 4, 20, 1_000_000);
	model("anthropic/claude-haiku-5-5", "Claude Haiku 5.5", 1, 0.1, 0.5, 1_000_000);
	model("openrouter/deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 2, 0.1, 0.4, 1_000_000);
	model("ollama/qwen3:1.7b", "Qwen3 1.7B", 1, 0, 0, 40_000);
	addApp(hub, { name: "Claude Code", mode: null, private: false, limit: { amount: 5, span: "day" } });
	const notes = addApp(hub, { name: "Notes", mode: "thrifty", private: true, limit: null });
	hub.db.run("UPDATE apps SET used_at = ? WHERE id = ?", hub.now().toISOString(), notes.app.id);
	seedModels(hub, model);
	usage(hub);
}

/** Providers in every state, a long list with most of it off, and some answers to take speeds from. */
function seedModels(
	hub: Hub,
	model: (id: string, label: string, tier: number, input: number, output: number, context: number) => void,
) {
	addKnown(hub);
	hub.db.run("UPDATE providers SET enabled = 1, key_sealed = ?, health = 'bad_key' WHERE id = 'google'", "x");
	model("google/gemini-4-neon", "Gemini 4 Neon", 3, 3, 15, 1_048_576);
	model("anthropic/claude-sonnet-5-6", "Claude Sonnet 5.6", 2, 2, 10, 1_000_000);
	model("openrouter/z-ai/glm-5.4", "GLM 5.4", 2, 1.4, 4.4, 1_048_576);
	model("openrouter/x-ai/grok-4.7", "Grok 4.7", 2, 2, 6, 500_000);
	model("ollama/qwen4:35b-a3b", "Qwen4 35B A3B", 2, 0, 0, 65_536);
	for (let index = 1; index <= 120; index++) {
		model(`openrouter/maker/model-${index}`, `Model ${index}`, 1, index / 100, index / 20, 128_000);
		editModel(hub, `openrouter/maker/model-${index}`, { enabled: false });
	}
	const answer = (id: string, ago: number, output: number, first: number, total: number) =>
		hub.db.run(
			`INSERT INTO ledger (at, model, provider, who_type, who_id, kind, input, output, cost, first_ms, total_ms, status)
			VALUES (?, ?, ?, 'chat', 'seed', 'quick', 900, ?, 0.004, ?, ?, 'ok')`,
			new Date(hub.now().getTime() - ago * 3_600_000).toISOString(),
			id,
			id.split("/")[0]!,
			output,
			first,
			total,
		).id;
	for (let index = 12; index > 0; index--)
		answer("ollama/qwen3:1.7b", index * 7, 180, 240, 4600 + index * 20);
	for (let index = 9; index > 0; index--) {
		const id = answer("anthropic/claude-opus-5-6", index * 5, 640, 1100, 9800 + index * 30);
		if (index < 8)
			hub.db.run(
				"INSERT INTO route_feedback (ledger, signal, weight, at) VALUES (?, ?, 1, ?)",
				id,
				index === 3 ? "down" : "up",
				hub.now().toISOString(),
			);
	}
}

/** Two months of requests up to a few hours ago, the same whatever the day, with a plan's use beside them, and three limits. */
function usage(hub: Hub) {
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
