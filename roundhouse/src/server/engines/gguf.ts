// Reads the head of a GGUF file: what the model is, without loading it. The file may come from anyone, so every
// length in it is checked before it is used.
import { open } from "node:fs/promises";

/** Bytes from `offset`, `length` of them or fewer at the end. */
export type Read = (offset: number, length: number) => Promise<Buffer>;

/** Elements kept in memory between answers. */
export type CacheShape = {
	/** Per token, in layers that remember everything. */
	key: number;
	value: number;
	/** Per token, in layers that only look back `window` tokens. */
	windowKey: number;
	windowValue: number;
	window: number;
	/** However long the conversation is. */
	fixed: number;
};
export type Shape = {
	architecture: string;
	name: string | null;
	layers: number;
	embedding: number;
	feedForward: number;
	heads: number;
	context: number;
	vocab: number;
	params: number;
	/** Of the word table. With no table of its own for output, engines keep this one twice. */
	embeddingBytes: number;
	tied: boolean;
	cache: CacheShape;
	template: boolean;
	tools: boolean;
	thinking: boolean;
	/** Parts the model is split into. */
	parts: number;
};

export class BadFile extends Error {}

const limits = { head: 256 << 20, key: 1 << 16, text: 4 << 20, pairs: 100_000, tensors: 200_000, kept: 4096 };
/** Bytes of each value type. 8 is text, 9 a list. */
const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/** Walks forward through a file, reading it a piece at a time. */
class Walk {
	#read: Read;
	#piece: number;
	#held: Buffer = Buffer.alloc(0);
	#start = 0;
	at = 0;
	constructor(read: Read, piece: number) {
		this.#read = read;
		this.#piece = piece;
	}
	async take(length: number): Promise<Buffer> {
		if (length > limits.text) throw new BadFile("A text in its header is too long.");
		if (this.at + length > limits.head) throw new BadFile("Its header is too long.");
		if (this.at < this.#start || this.at + length > this.#start + this.#held.length) {
			this.#held = await this.#read(this.at, Math.max(length, this.#piece));
			this.#start = this.at;
			if (this.#held.length < length) throw new BadFile("The file ends in the middle of its header.");
		}
		const from = this.at - this.#start;
		this.at += length;
		return this.#held.subarray(from, from + length);
	}
	async skip(length: number) {
		if (this.at + length > limits.head) throw new BadFile("Its header is too long.");
		this.at += length;
	}
	async u32() {
		return (await this.take(4)).readUInt32LE();
	}
	async count(max: number, what: string) {
		const value = (await this.take(8)).readBigUInt64LE();
		if (value > BigInt(max)) throw new BadFile(`Its header claims ${value} ${what}.`);
		return Number(value);
	}
	async text(max: number) {
		return (await this.take(await this.count(max, "bytes of text"))).toString("utf8");
	}
	async scalar(type: number): Promise<number | boolean> {
		const size = sizes[type];
		if (!size) throw new BadFile(`Its header has a value of an unknown type, ${type}.`);
		const bytes = await this.take(size);
		if (type === 0) return bytes.readUInt8();
		if (type === 1) return bytes.readInt8();
		if (type === 2) return bytes.readUInt16LE();
		if (type === 3) return bytes.readInt16LE();
		if (type === 4) return bytes.readUInt32LE();
		if (type === 5) return bytes.readInt32LE();
		if (type === 6) return bytes.readFloatLE();
		if (type === 7) return bytes[0] !== 0;
		if (type === 12) return bytes.readDoubleLE();
		return Number(type === 10 ? bytes.readBigUInt64LE() : bytes.readBigInt64LE());
	}
}

export type Value = number | boolean | string | (number | boolean)[] | { length: number };

async function value(walk: Walk, type: number): Promise<Value> {
	if (type === 8) return walk.text(limits.text);
	if (type !== 9) return walk.scalar(type);
	const of = await walk.u32();
	const length = await walk.count(limits.head, "items in a list");
	if (of === 8) {
		for (let i = 0; i < length; i++) await walk.skip(await walk.count(limits.text, "bytes of text"));
		return { length };
	}
	const size = sizes[of];
	if (!size) throw new BadFile("Its header has a list of an unknown type.");
	if (length > limits.kept) {
		await walk.skip(length * size);
		return { length };
	}
	const items: (number | boolean)[] = [];
	for (let i = 0; i < length; i++) items.push(await walk.scalar(of));
	return items;
}

/** Layers in a row of which the last sees everything, for models whose file leaves it out. From llama.cpp's src/models. */
const windowEvery: Record<string, number> = {
	gemma2: 2,
	gemma3: 6,
	gemma3n: 5,
	cohere2: 4,
	"gpt-oss": 2,
	exaone4: 4,
	"exaone-moe": 4,
	olmo2: 4,
	plamo3: 8,
	smallthinker: 4,
	afmoe: 4,
};

/** `size` is the whole file's, when it is known: a file that was cut short is refused. */
export async function readShape(read: Read, size: number | null, piece = 1 << 20): Promise<Shape> {
	const walk = new Walk(read, piece);
	if ((await walk.take(4)).toString("latin1") !== "GGUF") throw new BadFile("This isn't a GGUF file.");
	const version = await walk.u32();
	if (version !== 2 && version !== 3) throw new BadFile(`GGUF version ${version} isn't supported.`);
	const tensors = await walk.count(limits.tensors, "tensors");
	const pairs = await walk.count(limits.pairs, "settings");
	const all = new Map<string, Value>();
	for (let i = 0; i < pairs; i++) {
		const key = await walk.text(limits.key);
		all.set(key, await value(walk, await walk.u32()));
	}

	let params = 0;
	let last = 0;
	const starts: number[] = [];
	let embeddingAt = -1;
	let output = false;
	for (let i = 0; i < tensors; i++) {
		const name = await walk.text(limits.key);
		const dimensions = await walk.u32();
		if (dimensions > 8) throw new BadFile("A tensor in it has too many dimensions.");
		let elements = 1;
		for (let d = 0; d < dimensions; d++) elements *= await walk.count(2 ** 40, "elements in a tensor");
		await walk.u32();
		const start = await walk.count(Number.MAX_SAFE_INTEGER, "bytes");
		params += elements;
		last = Math.max(last, start);
		starts.push(start);
		if (name === "token_embd.weight") embeddingAt = start;
		if (name === "output.weight") output = true;
	}
	if (size !== null && tensors && walk.at + last >= size) {
		throw new BadFile("The file is shorter than its header says. It may not have been copied completely.");
	}

	const later = starts.filter((start) => start > embeddingAt);
	const embeddingEnd = later.length ? later.reduce((a, b) => Math.min(a, b)) : (size ?? 0) - walk.at;
	return shapeFrom(all, {
		params,
		embeddingBytes: embeddingAt < 0 ? 0 : Math.max(0, embeddingEnd - embeddingAt),
		tied: embeddingAt >= 0 && !output,
	});
}

/** The shape from a header's settings. Other formats bring theirs under GGUF's names. */
export function shapeFrom(
	all: Map<string, Value>,
	weights: Pick<Shape, "params" | "embeddingBytes" | "tied">,
): Shape {
	const architecture = all.get("general.architecture");
	if (typeof architecture !== "string")
		throw new BadFile("Its header doesn't say which kind of model it is.");
	const number = (key: string, fallback = 0) => {
		const found = all.get(`${architecture}.${key}`);
		const one = Array.isArray(found) ? Math.max(0, ...found.map(Number)) : found;
		return typeof one === "number" && Number.isFinite(one) && one >= 0 && one < 1e12 ? one : fallback;
	};
	const each = (key: string, fallback: number) => {
		const found = all.get(`${architecture}.${key}`);
		return (layer: number) => (Array.isArray(found) ? Number(found[layer] ?? 0) : number(key, fallback));
	};
	const layers = number("block_count");
	if (layers > 10_000) throw new BadFile(`Its header claims ${layers} layers.`);
	const words = all.get("tokenizer.ggml.tokens");
	const template = all.get("tokenizer.chat_template");
	const chat = typeof template === "string" ? template : "";
	const name = all.get("general.name");
	const heads = number("attention.head_count");
	return {
		architecture: architecture.slice(0, 100),
		name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : null,
		layers,
		embedding: number("embedding_length"),
		feedForward: number("feed_forward_length") || number("expert_feed_forward_length"),
		heads,
		context: Math.floor(number("context_length")),
		vocab: words && typeof words === "object" ? words.length : number("vocab_size"),
		...weights,
		cache: cacheShape(),
		template: !!chat,
		tools: /\btools\b/.test(chat),
		thinking: /<think>|enable_thinking|reasoning_content|<\|channel\|>/.test(chat),
		parts: Math.max(1, Number(all.get("split.count") ?? 1) || 1),
	};

	function cacheShape(): CacheShape {
		const cache = { key: 0, value: 0, windowKey: 0, windowValue: 0, window: 0, fixed: 0 };
		const kvHeads = each("attention.head_count_kv", heads);
		const perHead = heads ? number("embedding_length") / heads : 0;
		const key = number("attention.key_length", perHead);
		const val = number("attention.value_length", perHead);

		const window = number("attention.sliding_window");
		const pattern = all.get(`${architecture}.attention.sliding_window_pattern`);
		const every = typeof pattern === "number" ? pattern : (windowEvery[architecture as string] ?? 0);
		const slides = (layer: number) =>
			window > 0 && (Array.isArray(pattern) ? !!pattern[layer] : every > 1 && layer % every < every - 1);

		// Layers that keep a state of fixed size instead of every token.
		const state = number("ssm.state_size");
		const inner = number("ssm.inner_size");
		const conv = Math.max(0, number("ssm.conv_kernel") - 1);
		const fixed = conv * (inner + 2 * number("ssm.group_count") * state) + state * inner;
		const marked = all.get(`${architecture}.attention.recurrent_layers`);
		const interval = number("full_attention_interval", /^qwen3/.test(architecture as string) ? 4 : 0);
		const keepsState = (layer: number) => {
			if (Array.isArray(marked)) return !!marked[layer];
			return kvHeads(layer) === 0 || (fixed > 0 && interval > 1 && (layer + 1) % interval !== 0);
		};

		const own = layers - number("nextn_predict_layers") - number("attention.shared_kv_layers");
		for (let layer = 0; layer < own; layer++) {
			if (keepsState(layer)) cache.fixed += fixed;
			else if (slides(layer)) {
				cache.windowKey += kvHeads(layer) * number("attention.key_length_swa", key);
				cache.windowValue += kvHeads(layer) * number("attention.value_length_swa", val);
			} else {
				cache.key += kvHeads(layer) * key;
				cache.value += kvHeads(layer) * val;
			}
		}
		if (cache.windowKey) cache.window = window;
		return cache;
	}
}

export async function readShapeOf(path: string): Promise<Shape> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		return await readShape(async (offset, length) => {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await file.read(buffer, 0, length, offset);
			return buffer.subarray(0, bytesRead);
		}, size);
	} finally {
		await file.close();
	}
}
