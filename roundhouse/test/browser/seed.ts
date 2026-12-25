import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addApp } from "../../src/server/gateway/keys.ts";
import type { Hub } from "../../src/server/hub.ts";
import { addKnown } from "../../src/server/providers/health.ts";
import { editModel, saveModel } from "../../src/server/providers/models.ts";
import { correct, setPick } from "../../src/server/router/corrections.ts";
import type { Sample } from "./memory.ts";
import { seedBoard } from "./seed-board.ts";
import { conversations } from "./seed-chat.ts";
import { seedTasks } from "./seed-task.ts";
import { usage } from "./seed-usage.ts";

/** What the browser tests and screenshots start with. Add to it for your page; keep what is there. */
export function seed(hub: Hub, sample: Sample) {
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
	conversations(hub);
	addApp(hub, {
		name: "Claude Code",
		mode: null,
		private: false,
		projects: false,
		limit: { amount: 5, span: "day" },
	});
	const notes = addApp(hub, { name: "Notes", mode: "thrifty", private: true, projects: false, limit: null });
	hub.db.run("UPDATE apps SET used_at = ? WHERE id = ?", hub.now().toISOString(), notes.app.id);
	seedModels(hub, model);
	correct(hub, "Go over the numbers for the spring sale once more", "hard");
	setPick(hub, "writing", "anthropic/claude-haiku-5-5");
	seedTasks(hub);
	seedLocal(hub);
	seedBoard(hub, sample);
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
			VALUES (?, ?, ?, 'chat', 'seed', 'quick', 900, ?, ?, ?, ?, 'ok')`,
			new Date(hub.now().getTime() - ago * 3_600_000).toISOString(),
			id,
			id.split("/")[0]!,
			output,
			id.startsWith("ollama/") ? 0 : 0.004,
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

/** Model files and an engine. No file has anything in it, and nothing here can run. */
function seedLocal(hub: Hub) {
	const now = hub.now().getTime();
	const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
	const sha = (letter: string) => letter.repeat(40);
	const trial = {
		verdict: "better",
		words: "12% quicker at writing, and every answer was right.",
		at: ago(2),
		model: "Qwen3-1.7B-Q4_K_M.gguf",
		prompts: 1,
		next: { build: "new", starts: true, right: 1, prompt: 410, output: 47 },
		current: { build: "now", starts: true, right: 1, prompt: 402, output: 42 },
		noise: 0.03,
		answers: [{ prompt: "What is 17 times 3?", next: "51", current: "17 times 3 is 51.", right: true }],
	};
	hub.db.run(
		`INSERT INTO engines (id, name, recipe, repo, follow, current_build, upstream_sha, upstream_label, upstream_at, news, checked_at, created_at)
		VALUES ('main', 'llama.cpp', 'llama.cpp', 'https://github.com/ggml-org/llama.cpp', 'tag:b#', 'now', ?, 'b9412', ?, ?, ?, ?)`,
		sha("d"),
		ago(3),
		JSON.stringify({
			count: 14,
			subjects: [
				{ sha: sha("d"), subject: "server : keep the prompt cache when a slot is reused", at: ago(3) },
				{ sha: sha("e"), subject: "ggml : quicker matrix multiplication on AVX-512", at: ago(9) },
			],
		}),
		ago(1),
		ago(400),
	);
	const build = (id: string, letter: string, label: string, state: string, hours: number, more: object) => {
		const { origin = "source", words = null, error = null } = more as Record<string, string | null>;
		hub.db.run(
			`INSERT INTO builds (id, engine, sha, label, origin, state, bytes, trial, error, created_at)
			VALUES (?, 'main', ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			sha(letter),
			label,
			origin,
			state,
			state === "ready" ? 184_000_000 : 0,
			words,
			error,
			ago(hours),
		);
	};
	build("new", "a", "b9398", "ready", 26, { words: JSON.stringify(trial) });
	build("bad", "b", "b9377", "failed", 90, {
		error: "The compiler stopped at ggml-cpu.c. Its log says why.",
	});
	build("now", "c", "b9350", "ready", 200, { origin: "release" });

	const shape = {
		architecture: "qwen3",
		name: "Qwen3 1.7B",
		layers: 28,
		embedding: 2048,
		feedForward: 6144,
		heads: 16,
		context: 40_960,
		vocab: 151_936,
		params: 1_720_000_000,
		embeddingBytes: 175_000_000,
		tied: true,
		cache: { key: 28_672, value: 28_672, windowKey: 0, windowValue: 0, window: 0, fixed: 0 },
		tools: true,
		thinking: true,
		parts: 1,
		template: true,
	};
	const path = join(hub.home, "Qwen3-1.7B-Q4_K_M.gguf");
	writeFileSync(path, "");
	const file = (id: string, repo: string | null, bytes: number, got: number, state: string, more: object) => {
		const { error = null, meta = {} } = more as { error?: string; meta?: object };
		hub.db.run(
			`INSERT INTO local_files (id, repo, file, path, bytes, got, state, error, meta, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			repo,
			`${id}.gguf`,
			path,
			bytes,
			got,
			state,
			error,
			JSON.stringify(meta),
			ago(30),
		);
	};
	file("Qwen3-1.7B-Q4_K_M", "Qwen/Qwen3-1.7B-GGUF", 1_107_000_000, 1_107_000_000, "ready", {
		meta: { quant: "Q4_K_M", shape, context: 16_384 },
	});
	file("gemma-4-31b-it-Q8_0", "ggml-org/gemma-4-31b-it-GGUF", 33_000_000_000, 9_100_000_000, "failed", {
		error: "Hugging Face stopped answering. What was downloaded is kept.",
		meta: { quant: "Q8_0", parts: [] },
	});
}

/** Logs of the tests' own, so none ever reads those of whoever runs it. One set for all hubs: it is an environment. */
const logs = mkdtempSync(join(tmpdir(), "roundhouse-browser-logs-"));
process.env.CLAUDE_CONFIG_DIR = join(logs, "claude");
process.env.CODEX_HOME = join(logs, "codex");
const folder = join(logs, "claude", "projects", "-work-shop");
mkdirSync(folder, { recursive: true });
writeFileSync(
	join(folder, "seed.jsonl"),
	[1, 2, 3]
		.map((index) => ({
			type: "assistant",
			timestamp: new Date(Date.now() - index * 3_600_000).toISOString(),
			cwd: "/work/shop",
			sessionId: "seed",
			requestId: `req_seed_${index}`,
			message: {
				id: `msg_seed_${index}`,
				role: "assistant",
				model: "claude-opus-5-6",
				usage: { input_tokens: 1200, output_tokens: 300 },
			},
		}))
		.map((line) => `${JSON.stringify(line)}\n`)
		.join(""),
);
