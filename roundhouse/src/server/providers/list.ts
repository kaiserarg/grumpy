// What each provider says about its models. They all have /models, and most say more somewhere else.
import type { Listed } from "./adapter.ts";
import { address, type Caller } from "./wire.ts";

type Row = Record<string, unknown>;
const rows = (value: unknown, key: string): Row[] => {
	const list = (value as Row | null)?.[key];
	return Array.isArray(list) ? list.filter((row) => row && typeof row === "object") : [];
};
const size = (value: unknown) => (typeof value === "number" && value > 0 ? Math.floor(value) : undefined);
const words = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const has = (value: unknown, word: string) => (Array.isArray(value) ? value.includes(word) : undefined);
/** Models in the same list that don't chat. */
const other =
	/embed|whisper|tts|dall-e|image|imagen|veo|sora|audio|realtime|transcribe|moderation|rerank|babbage|davinci|instruct-\d|^aqa$/i;

/** Without the fields nobody told us. */
const known = (listed: Listed) =>
	Object.fromEntries(Object.entries(listed).filter(([, value]) => value !== undefined)) as Listed;

export async function list(caller: Caller): Promise<Listed[]> {
	const { baseUrl, local } = caller.place;
	if (caller.dialect === "gemini") return gemini(caller);
	const answer = await caller.getJson(address(baseUrl, "/models"));
	const all = rows(answer, "data").filter((row) => words(row.id));
	if (caller.dialect === "openrouter") return all.flatMap(openrouter);
	if (caller.dialect === "openai")
		return all.filter((row) => !other.test(String(row.id))).map((row) => ({ name: String(row.id) }));
	const owner = all[0]?.owned_by;
	if (owner === "llamacpp") return llamacpp(caller, all);
	if (local && owner !== "vllm") {
		const found = (await ollama(caller)) ?? (await lmstudio(caller));
		if (found) return found;
	}
	return all
		.filter((row) => !/embed|rerank/i.test(String(row.id)))
		.map((row) =>
			// vLLM says max_model_len; Groq, Together and others one of the rest.
			known({
				name: String(row.id),
				label: words(row.display_name),
				context: size(row.max_model_len) ?? size(row.context_window) ?? size(row.context_length),
				maxOutput: size(row.max_completion_tokens),
			}),
		);
}

function openrouter(row: Row): Listed[] {
	const about = row.architecture as Row | undefined;
	const top = row.top_provider as Row | undefined;
	if (has(about?.output_modalities, "text") === false) return [];
	return [
		known({
			name: String(row.id),
			label: words(row.name),
			context: size(top?.context_length) ?? size(row.context_length),
			maxOutput: size(top?.max_completion_tokens),
			images: has(about?.input_modalities, "image"),
			tools: has(row.supported_parameters, "tools"),
			thinking: has(row.supported_parameters, "reasoning"),
		}),
	];
}

/** Gemini's own list has the sizes. Its OpenAI-compatible one only has names. */
async function gemini(caller: Caller): Promise<Listed[]> {
	const { baseUrl, key } = caller.place;
	const url = address(baseUrl.replace(/\/openai\/?$/, ""), "/models");
	const found: Listed[] = [];
	for (let page = ""; ; ) {
		url.search = new URLSearchParams({ pageSize: "1000", ...(page ? { pageToken: page } : {}) }).toString();
		const answer = await caller.getJson(url, { headers: { authorization: "", "x-goog-api-key": key ?? "" } });
		for (const row of rows(answer, "models")) {
			const name = String(row.name ?? "").replace(/^models\//, "");
			if (!name || other.test(name) || has(row.supportedGenerationMethods, "generateContent") === false)
				continue;
			found.push(
				known({
					name,
					label: words(row.displayName),
					context: size(row.inputTokenLimit),
					maxOutput: size(row.outputTokenLimit),
					thinking: typeof row.thinking === "boolean" ? row.thinking : undefined,
				}),
			);
		}
		const next = words((answer as Row).nextPageToken);
		if (!next || next === page) return found;
		page = next;
	}
}

/** Next to /v1, not under it. */
const beside = (caller: Caller, path: string) => new URL(path, caller.place.baseUrl);

async function llamacpp(caller: Caller, all: Row[]): Promise<Listed[]> {
	return Promise.all(
		all.map(async (row) => {
			const about = row.meta as Row | null | undefined;
			const url = beside(caller, "/props");
			// A server that switches between models would load this one just to describe it.
			const props = (all.length === 1 ? await caller.getJson(url).catch(() => null) : null) as Row | null;
			const can = props?.chat_template_caps as Row | undefined;
			const settings = props?.default_generation_settings as Row | undefined;
			const template = words(props?.chat_template);
			const name = String(row.id);
			return known({
				name,
				label: name.includes("/")
					? name
							.split("/")
							.at(-1)
							?.replace(/\.gguf$/i, "")
					: undefined,
				context: size(settings?.n_ctx) ?? size(about?.n_ctx) ?? size(about?.n_ctx_train),
				images: has((row.architecture as Row | undefined)?.input_modalities, "image"),
				tools: typeof can?.supports_tools === "boolean" ? can.supports_tools : undefined,
				thinking: template ? /<think>|enable_thinking|reasoning_content/.test(template) : undefined,
			});
		}),
	);
}

async function ollama(caller: Caller): Promise<Listed[] | null> {
	const tags = await caller.getJson(beside(caller, "/api/tags")).catch(() => null);
	if (!Array.isArray((tags as Row | null)?.models)) return null;
	const running = await caller.getJson(beside(caller, "/api/ps")).catch(() => null);
	const loaded = new Map(rows(running, "models").map((row) => [row.name, size(row.context_length)]));
	const found = await Promise.all(
		rows(tags, "models").map(async (row): Promise<Listed[]> => {
			const name = words(row.name) ?? words(row.model);
			// Ollama's cloud models are listed beside the local ones, and would leave the machine.
			if (!name || row.remote_host || row.remote_model) return [];
			const about = (await caller
				.getJson(beside(caller, "/api/show"), { method: "POST", body: JSON.stringify({ model: name }) })
				.catch(() => null)) as Row | null;
			const can = about?.capabilities;
			if (has(can, "completion") === false) return [];
			const most = Object.entries((about?.model_info as Row) ?? {}).find(([key]) =>
				key.endsWith(".context_length"),
			);
			const set = /^num_ctx\s+(\d+)/m.exec(String(about?.parameters ?? ""))?.[1];
			// Not what the model could take: Ollama cuts longer prompts without a word. It starts with 4k on most machines
			// and says what it really gave a model once that is running.
			const context = loaded.get(name) ?? size(Number(set)) ?? Math.min(size(most?.[1]) ?? 4096, 4096);
			return [
				known({
					name,
					context,
					images: has(can, "vision"),
					tools: has(can, "tools"),
					thinking: has(can, "thinking"),
				}),
			];
		}),
	);
	return found.flat();
}

async function lmstudio(caller: Caller): Promise<Listed[] | null> {
	const answer = await caller.getJson(beside(caller, "/api/v1/models")).catch(() => null);
	if (!Array.isArray((answer as Row | null)?.models)) return null;
	return rows(answer, "models")
		.filter((row) => row.type === "llm" && words(row.key))
		.map((row) => {
			const can = row.capabilities as Row | undefined;
			const loaded = rows(row, "loaded_instances")[0]?.config as Row | undefined;
			return known({
				name: String(row.key),
				label: words(row.display_name),
				context: size(loaded?.context_length) ?? size(row.max_context_length),
				images: typeof can?.vision === "boolean" ? can.vision : undefined,
				tools: typeof can?.trained_for_tool_use === "boolean" ? can.trained_for_tool_use : undefined,
				thinking: can ? !!can.reasoning : undefined,
			});
		});
}
