import { addApp } from "../../src/server/gateway/keys.ts";
import type { Hub } from "../../src/server/hub.ts";
import { addKnown } from "../../src/server/providers/health.ts";
import { editModel, saveModel } from "../../src/server/providers/models.ts";

/** What the browser tests and screenshots start with. Add to it for your page; keep what is there. */
export function seed(hub: Hub) {
	hub.db.set("welcomed", true);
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
	const project = (id: string, name: string) =>
		hub.db.run(
			"INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES (?, ?, ?, '2026-12-01T09:00:00.000Z')",
			id,
			name,
			`/home/you/${id}`,
		);
	project("shop", "Shop");
	project("atlas", "Atlas");
	addApp(hub, { name: "Claude Code", mode: null, private: false, limit: { amount: 5, span: "day" } });
	const notes = addApp(hub, { name: "Notes", mode: "thrifty", private: true, limit: null });
	hub.db.run("UPDATE apps SET used_at = ? WHERE id = ?", hub.now().toISOString(), notes.app.id);
	seedModels(hub, model);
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
