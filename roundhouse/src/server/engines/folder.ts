// What a model is when it isn't one GGUF file: a folder of safetensors, a .basalt pack, or Strata's run configuration.
// All of it may come from anyone, so sizes are checked before anything is read, and nothing in it is ever run.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Format } from "../../shared/engine.ts";
import { BadFile, readShapeOf, type Shape, shapeFrom, type Value } from "./gguf.ts";

export type Found = { format: Format; shape: Shape; bytes: number };

const mib = 1024 * 1024;
const unknown = { params: 0, embeddingBytes: 0, tied: false };

/** Which kind of model is at this path. A GGUF file is known by what is in it, so anything else counts as one. */
export async function readModel(path: string): Promise<Found> {
	const here = await stat(path);
	if (here.isDirectory()) return folder(path);
	if (/\.basalt$/i.test(path)) return basalt(path, here.size);
	if (/\.json$/i.test(path)) return strata(path);
	return { format: "gguf", shape: await readShapeOf(path), bytes: here.size };
}

const text = async (path: string, most: number) => {
	const { size } = await stat(path);
	if (size > most) throw new BadFile(`${basename(path)} is too large to be what its name says.`);
	return readFile(path, "utf8");
};
async function json(path: string, most = 16 * mib): Promise<Record<string, unknown>> {
	try {
		return z.record(z.string(), z.unknown()).parse(JSON.parse(await text(path, most)));
	} catch (error) {
		if (error instanceof BadFile) throw error;
		throw new BadFile(`${basename(path)} is missing or can't be read.`);
	}
}

/** What GGUF calls the settings that Hugging Face's config.json has. */
const names: Record<string, string> = {
	num_hidden_layers: "block_count",
	hidden_size: "embedding_length",
	intermediate_size: "feed_forward_length",
	num_attention_heads: "attention.head_count",
	num_key_value_heads: "attention.head_count_kv",
	max_position_embeddings: "context_length",
	vocab_size: "vocab_size",
	sliding_window: "attention.sliding_window",
};

async function folder(path: string): Promise<Found> {
	const files = (await readdir(path)).filter((name) => name.endsWith(".safetensors"));
	if (!files.length)
		throw new BadFile(
			"This folder has no .safetensors files. Give a folder with a model from Hugging Face, or the path of a .gguf file.",
		);
	const config = await json(join(path, "config.json"));
	// Models that see pictures keep the settings of the part that writes in here.
	const inner = z.record(z.string(), z.unknown()).safeParse(config.text_config);
	const from = inner.success ? { ...config, ...inner.data } : config;
	const kind = typeof from.model_type === "string" ? from.model_type : "unknown";
	const all = new Map<string, Value>([["general.architecture", kind]]);
	for (const [theirs, ours] of Object.entries(names)) {
		const value = from[theirs];
		if (typeof value === "number") all.set(`${kind}.${ours}`, value);
	}
	if (typeof from.head_dim === "number")
		for (const part of ["key", "value"]) all.set(`${kind}.attention.${part}_length`, from.head_dim);
	const template =
		(await text(join(path, "chat_template.jinja"), 4 * mib).catch(() => null)) ??
		(await json(join(path, "tokenizer_config.json")).catch(() => null))?.chat_template;
	if (typeof template === "string") all.set("tokenizer.chat_template", template);
	all.set("general.name", nameOf(path));
	let bytes = 0;
	for (const file of files) bytes += (await stat(join(path, file))).size;
	// MLX's own tools write this setting. Hugging Face's name for it is quantization_config.
	return { format: config.quantization ? "mlx" : "safetensors", shape: shapeFrom(all, unknown), bytes };
}

/** Hugging Face's cache keeps a model in models--OWNER--NAME/snapshots/COMMIT. */
export const nameOf = (path: string) =>
	/models--[^/]+?--([^/]+)\/snapshots\/[^/]+$/.exec(path)?.[1] ?? basename(path);

/** The head of a pack, as include/basalt/core/model_format.hpp describes it. */
async function basalt(path: string, size: number): Promise<Found> {
	const file = await open(path, "r");
	try {
		const read = async (offset: number, length: number) => {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await file.read(buffer, 0, length, offset);
			if (bytesRead < length) throw new BadFile("The file is shorter than its header says.");
			return buffer;
		};
		const head = await read(0, 64);
		if (head.toString("latin1", 0, 8) !== "BASALTMF") throw new BadFile("This isn't a Basalt file.");
		const version = head.readUInt32LE(8);
		if (version !== 2 && version !== 3) throw new BadFile(`Basalt's format ${version} isn't known here yet.`);
		if (head[24])
			throw new BadFile("This is a later part of a model. Give the first one, ending in -01.basalt.");
		const sections = head.readUInt32LE(12);
		if (sections > 511) throw new BadFile("Its header has too many sections.");
		const table = await read(64, sections * 128);
		const at = Array.from({ length: sections }, (_, i) => table.subarray(i * 128, (i + 1) * 128)).find(
			(entry) => entry.toString("latin1", 0, 64).replace(/\0+$/, "") === "meta",
		);
		if (!at) throw new BadFile("Its header doesn't say which kind of model it is.");
		const length = Number(at.readBigUInt64LE(72));
		if (length > 64 * mib) throw new BadFile("Its description is too long.");
		let kv: unknown;
		try {
			kv = JSON.parse((await read(Number(at.readBigUInt64LE(64)), length)).toString("utf8")).gguf_kv;
		} catch (error) {
			if (error instanceof BadFile) throw error;
		}
		const given = z.record(z.string(), z.unknown()).safeParse(kv);
		if (!given.success) throw new BadFile("Its description can't be read.");
		const all = new Map<string, Value>();
		for (const [key, value] of Object.entries(given.data))
			if (["string", "number", "boolean"].includes(typeof value)) all.set(key, value as Value);
			else if (Array.isArray(value))
				all.set(key, value.some((one) => typeof one === "string") ? { length: value.length } : value);
		let bytes = size;
		const more = head[25] ?? 0;
		for (let part = 2; part <= more + 1; part++) {
			const name = path.replace(/-01\.basalt$/i, `-${String(part).padStart(2, "0")}.basalt`);
			const there = name === path ? null : await stat(name).catch(() => null);
			if (!there) throw new BadFile(`This model comes in ${more + 1} parts, and part ${part} is missing.`);
			bytes += there.size;
		}
		return { format: "basalt", shape: shapeFrom(all, unknown), bytes };
	} finally {
		await file.close();
	}
}

const Run = z.object({
	exe: z.string(),
	args: z.array(z.union([z.string(), z.number()])).max(500),
	model_name: z.string().max(200).optional(),
});

/** What Strata's setup writes for a model it has prepared. */
async function strata(path: string): Promise<Found> {
	const given = Run.safeParse(await json(path, mib));
	if (!given.success || !/^strata-.+\.json$/.test(basename(path)))
		throw new BadFile("This isn't a model that Strata has set up. Those are called strata-….json.");
	const { exe, model_name } = given.data;
	// Strata starts whatever program is named here, so a file from somebody else could name any.
	if (!/^component:strata-[\w-]{1,60}$/.test(exe))
		throw new BadFile(
			"This file names a program of its own to start. The hub only takes the ones that use Strata's own engine.",
		);
	const args = given.data.args.map(String);
	const context = ["--max-context", "--context", "--ctx"]
		.map((flag) => Number(args[args.indexOf(flag) + 1]))
		.find((value, i) => args.includes(["--max-context", "--context", "--ctx"][i]!) && value > 0);
	let bytes = 0;
	for (const one of new Set(args.filter((arg) => isAbsolute(arg))))
		bytes += (await stat(one).catch(() => null))?.size ?? 0;
	const name = model_name ?? basename(path, ".json").slice("strata-".length);
	const all = new Map<string, Value>([
		["general.architecture", "strata"],
		["general.name", name],
		["strata.block_count", 1],
		["strata.context_length", context ?? 8192],
	]);
	return { format: "strata", shape: shapeFrom(all, unknown), bytes };
}
