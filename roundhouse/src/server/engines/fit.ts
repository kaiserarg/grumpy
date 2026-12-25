// Will this model fit? An estimate from the file's header, made to agree with what llama.cpp reports.
import type { Fit, Machine } from "../../shared/local.ts";
import type { Shape } from "./gguf.ts";

const mib = 1024 * 1024;
const gib = 1024 * mib;
/** Tokens llama.cpp works on at once, unless told otherwise. */
const batch = 512;
/** Bytes per element of the cache, for --cache-type-k and -v. */
const cacheTypes: Record<string, number> = {
	f32: 4,
	f16: 2,
	bf16: 2,
	q8_0: 34 / 32,
	q5_0: 22 / 32,
	q5_1: 24 / 32,
};
Object.assign(cacheTypes, { q4_0: 18 / 32, q4_1: 20 / 32 });
export const cacheTypeNames = Object.keys(cacheTypes);

export const size = (bytes: number) =>
	bytes >= 0.95 * gib ? `${(bytes / gib).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / mib))} MB`;

/** Bytes that running this model takes. `bytes` is the size of its file or files. */
export function estimate(shape: Shape, bytes: number, context: number, args: string[] = []) {
	const after = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
	const ubatch = Number(after("--ubatch-size")) || batch;
	const slots = Number(after("--parallel")) || 1;
	const key = cacheTypes[after("--cache-type-k") ?? "f16"] ?? 2;
	const val = cacheTypes[after("--cache-type-v") ?? "f16"] ?? 2;
	const pad = (cells: number) => Math.ceil(cells / 256) * 256;
	const cells = pad(context);
	const seen = args.includes("--swa-full")
		? cells
		: Math.min(cells, pad(shape.cache.window * slots + ubatch));
	const cache =
		cells * (shape.cache.key * key + shape.cache.value * val) +
		seen * (shape.cache.windowKey * key + shape.cache.windowValue * val) +
		shape.cache.fixed * 4 * slots;
	const weights = bytes + (shape.tied ? shape.embeddingBytes : 0);
	const work = ubatch * 4 * (2 * shape.embedding + 3 * shape.feedForward) + cells * ubatch * 2 + 64 * mib;
	return {
		total: Math.round(weights + cache + work),
		weights: Math.round(weights),
		cache: Math.round(cache),
		work: Math.round(work),
	};
}

/** What a model may take here, and from where it gets uncomfortable. */
export function budget(on: Machine): { comfortable: number; most: number; free: number } {
	const vram = on.gpus.reduce((sum, gpu) => sum + gpu.total, 0);
	const vramFree = on.gpus.reduce((sum, gpu) => sum + gpu.free, 0);
	// The system and the programs you work in need some too.
	const rest = Math.max(0, on.ram - Math.max(1.5 * gib, on.ram * 0.1));
	// macOS lets the graphics part have about three quarters.
	if (on.unified) return { comfortable: on.ram * 0.6, most: Math.min(rest, on.ram * 0.75), free: on.free };
	if (vram) return { comfortable: vram * 0.92, most: vram * 0.95 + rest, free: vramFree + on.free };
	return { comfortable: rest * 0.8, most: rest, free: on.free };
}

export function fit(shape: Shape, bytes: number, context: number, on: Machine, args: string[] = []): Fit {
	const need = estimate(shape, bytes, context, args);
	const { comfortable, most } = budget(on);
	const verdict = need.total <= comfortable ? "fits" : need.total <= most ? "tight" : "big";
	const where = on.unified || !on.gpus.length ? "memory" : verdict === "fits" ? "graphics memory" : "memory";
	const words = `${context.toLocaleString("en")} tokens of context`;
	const notes = {
		fits: `Needs about ${size(need.total)} of ${where} with ${words}. This machine can give it ${size(comfortable)}.`,
		tight: on.gpus.length
			? `Needs about ${size(need.total)} with ${words}, more than the graphics card has. Part of it will run on the processor, which is slower.`
			: `Needs about ${size(need.total)} with ${words}. This machine can give it ${size(most)} at most, so other programs may slow down.`,
		big: `Needs about ${size(need.total)} with ${words}. This machine can give it ${size(most)} at most.`,
	};
	return {
		verdict,
		need,
		budget: Math.round(verdict === "fits" ? comfortable : most),
		context,
		note: notes[verdict],
	};
}

/** The longest useful context that still fits well, when a person didn't choose one. */
export function goodContext(shape: Shape, bytes: number, on: Machine, args: string[] = []): number {
	const longest = shape.context || 4096;
	const choices = [32_768, 16_384, 8192].filter((context) => context < longest);
	if (longest <= 32_768) choices.unshift(longest);
	return (
		choices.find((context) => fit(shape, bytes, context, on, args).verdict === "fits") ??
		Math.min(4096, longest)
	);
}
