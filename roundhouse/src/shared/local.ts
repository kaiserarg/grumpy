// Model files on this machine, whether they fit, and the servers that run them.
import { z } from "zod";
import { Format } from "./engine.ts";

export const Machine = z.object({
	/** Bytes this machine may use: the smaller of what it has and what a container allows. */
	ram: z.number(),
	free: z.number(),
	gpus: z.array(z.object({ name: z.string(), total: z.number(), free: z.number() })),
	/** Apple silicon: the graphics part uses the same memory. */
	unified: z.boolean(),
});
export type Machine = z.infer<typeof Machine>;

export const Fit = z.object({
	verdict: z.enum(["fits", "tight", "big"]),
	/** Bytes. An estimate: see docs/local-models.md for how far off it was. */
	need: z.object({ total: z.number(), weights: z.number(), cache: z.number(), work: z.number() }),
	/** Bytes this machine can give to a model. */
	budget: z.number(),
	context: z.number().int(),
	/** One plain sentence with the numbers. */
	note: z.string(),
});
export type Fit = z.infer<typeof Fit>;

export const RunState = z.object({
	state: z.enum(["off", "starting", "on", "stopping", "failed"]),
	/** Why it failed, or what it is waiting for. */
	why: z.string().nullable(),
	/** Answers in progress. */
	uses: z.number().int(),
	build: z.string().nullable(),
	since: z.string().nullable(),
});
export type RunState = z.infer<typeof RunState>;

export const LocalFile = z.object({
	/** The model's id is engine/ID. */
	id: z.string(),
	label: z.string(),
	repo: z.string().nullable(),
	file: z.string(),
	path: z.string(),
	bytes: z.number(),
	got: z.number(),
	state: z.enum(["downloading", "ready", "failed"]),
	error: z.string().nullable(),
	quant: z.string().nullable(),
	/** Which engines can run it. */
	format: Format,
	architecture: z.string().nullable(),
	/** The longest context the model was made for. */
	maxContext: z.number().int().nullable(),
	/** Set by a person. Null: the hub picks. */
	context: z.number().int().nullable(),
	engine: z.string().nullable(),
	pinnedBuild: z.string().nullable(),
	args: z.array(z.string()),
	fit: Fit.nullable(),
	run: RunState,
});
export type LocalFile = z.infer<typeof LocalFile>;

export const Repo = z.object({
	repo: z.string(),
	downloads: z.number(),
	likes: z.number(),
	updated: z.string().nullable(),
	architecture: z.string().nullable(),
	context: z.number().nullable(),
	/** Its owner asks for a sign-in on Hugging Face, so the hub can't download it. */
	gated: z.boolean(),
});
export type Repo = z.infer<typeof Repo>;

export const RepoFile = z.object({
	/** The first part, when it comes in several. */
	file: z.string(),
	quant: z.string().nullable(),
	bytes: z.number(),
	parts: z.number().int(),
	fit: Fit.nullable(),
	/** The file's id here, when it is on this machine already. */
	have: z.string().nullable(),
});
export type RepoFile = z.infer<typeof RepoFile>;

export const Download = z.object({ repo: z.string().max(200), file: z.string().max(400) });
export const OwnFile = z.object({ path: z.string().min(1).max(4000) });
/** How long a model may stay loaded without being used. 0: for good. */
export const Idle = z.object({ minutes: z.number().int().min(0).max(1440) });
export const FileChange = z.object({
	engine: z.string().nullable().optional(),
	pinnedBuild: z.string().nullable().optional(),
	context: z.number().int().min(512).max(10_000_000).nullable().optional(),
	args: z.array(z.string().max(200)).max(40).optional(),
});
export type FileChange = z.infer<typeof FileChange>;
