import type { Hub } from "../../src/server/hub.ts";
import { addKnown } from "../../src/server/providers/health.ts";
import { saveModel } from "../../src/server/providers/models.ts";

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
	addKnown(hub);
	const project = (id: string, name: string) =>
		hub.db.run(
			"INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES (?, ?, ?, '2026-12-01T09:00:00.000Z')",
			id,
			name,
			`/home/you/${id}`,
		);
	project("shop", "Shop");
	project("atlas", "Atlas");
}
