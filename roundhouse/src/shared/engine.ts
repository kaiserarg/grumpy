import { z } from "zod";

/** What to follow: "branch:master", "tag:b#" (the newest; # is any number, * any text) or "commit:SHA". */
export const Follow = z
	.string()
	.trim()
	.regex(
		/^(branch:(?![-/.])[\w./-]{1,200}|tag:(?![-/.])[\w./#*-]{1,200}|commit:[0-9a-f]{40})$/,
		"Say branch:NAME, tag:PATTERN or commit:SHA (all 40 characters).",
	)
	.refine((follow) => !follow.includes(".."), "That isn't a name git allows.");

/** Git over https and nothing else: other addresses can run commands (ext::) or read files on this machine. */
export const RepoAddress = z
	.string()
	.trim()
	.max(500)
	.refine((text) => {
		const url = URL.parse(text);
		return url?.protocol === "https:" && url.pathname.length > 1 && !url.search && !url.hash;
	}, "Use the repository's https:// address.")
	.refine((text) => {
		const url = URL.parse(text);
		return !url?.username && !url?.password;
	}, "Leave the name and password out of the address. Only public repositories can be followed.");

const settings = {
	name: z.string().trim().min(1).max(60),
	follow: Follow,
	/** Build by itself when upstream has something new. */
	autoBuild: z.boolean(),
	/** Switch by itself when the trial says better or the same. */
	autoPromote: z.boolean(),
};

export const NewEngine = z.object({
	name: settings.name.optional(),
	recipe: z.string(),
	/** Left out: the recipe's own repository. */
	repo: RepoAddress.optional(),
	follow: Follow.optional(),
	autoBuild: settings.autoBuild.default(false),
	autoPromote: settings.autoPromote.default(false),
	/** The person was told that this repository's code will run on this machine, and said yes. */
	runsItsCode: z.literal(
		true,
		"Building runs this repository's code on your machine. Say yes to that first.",
	),
});
export type NewEngine = z.input<typeof NewEngine>;

export const EngineChange = z.object(settings).partial();
export type EngineChange = z.infer<typeof EngineChange>;

export type BuildState = "queued" | "building" | "trying" | "ready" | "failed" | "removed";

/** One build's numbers in a trial. Speeds are tokens per second, the middle of its samples. */
export type TrialSide = { build: string; starts: boolean; right: number; prompt: number; output: number };

export type Trial = {
	verdict: "better" | "same" | "worse" | "noisy" | "broken" | "alone" | "untried";
	/** The verdict in words, with the numbers. */
	words: string;
	at: string;
	/** The model file both were tried with. */
	model: string | null;
	prompts: number;
	next: TrialSide | null;
	current: TrialSide | null;
	/** The largest difference seen between two runs of the same build: 0.04 is 4%. */
	noise: number | null;
	/** What each prompt got, so a person can judge the answers too. */
	answers: { prompt: string; next: string; current: string | null; right: boolean }[];
};

export type Build = {
	id: string;
	engine: string;
	sha: string;
	/** A tag or the short commit. */
	label: string;
	origin: "source" | "release";
	state: BuildState;
	trial: Trial | null;
	error: string | null;
	/** Disk it takes. */
	bytes: number;
	/** 0 to 1 while building, when the build tool says. */
	progress: number | null;
	startedAt: string | null;
	finishedAt: string | null;
	createdAt: string;
};

export type News = {
	/** Commits since the build in use. Null when there is no build in use, or it isn't in the history. */
	count: number | null;
	/** The newest first, at most 30. */
	subjects: { sha: string; subject: string; at: string }[];
};

export type Engine = {
	id: string;
	name: string;
	recipe: string;
	repo: string;
	follow: string;
	autoBuild: boolean;
	autoPromote: boolean;
	current: string | null;
	/** The one before, still there to go back to. */
	previous: string | null;
	upstream: { sha: string; label: string; at: string | null } | null;
	news: News | null;
	checkedAt: string | null;
	checkError: string | null;
	bytes: number;
	/** Newest first, without removed ones. */
	builds: Build[];
};

export type Tool = { name: string; found: boolean; why: string; get: string };
export type Machine = {
	/** What a build here will use. */
	backend: "cuda" | "metal" | "vulkan" | "cpu";
	backendWords: string;
	tools: Tool[];
	canBuild: boolean;
	/** Whether the project's own ready-made program exists for this kind of machine. */
	canRelease: boolean;
	/** What that program computes on. Null when there is none. */
	releaseWords: string | null;
};

/** What a model on this machine is stored as. "strata" is a run configuration that Strata's own setup wrote. */
export const Format = z.enum(["gguf", "safetensors", "mlx", "basalt", "strata"]);
export type Format = z.infer<typeof Format>;

/** One engine of the catalogue. */
export type RecipeInfo = {
	id: string;
	name: string;
	repo: string;
	follow: string;
	/** One line: what it is good at. */
	about: string;
	/** Built from source here, a ready-made program, or a Python package in an environment of its own. */
	make: "source" | "program" | "python";
	formats: Format[];
	license: string;
	site: string;
	/** The machine it is for, in words. */
	needs: string;
	/** What the hub can't do with it yet, in words. */
	notYet: string | null;
	/** Whether a fork of it can be followed too. */
	forks: boolean;
	/** Whether the hub's makers have run it with the hub, for real. */
	tried: boolean;
	/** Runs only some models of its formats, so it is the last to be chosen by itself. */
	picky: boolean;
	fits: Fits;
};
/** Which engine goes first when nobody chose one: llama.cpp, then the others, and those that are picky last. */
export const turn = (recipe: { id: string; picky?: boolean }) =>
	recipe.id === "llama.cpp" ? 0 : recipe.picky ? 2 : 1;
/** Whether this machine can run an engine. `note` says why not, or what the hub couldn't find out. */
export type Fits = { ok: boolean; note: string | null };

/** Engines that install and update themselves. The hub doesn't build them, and finds them while they run (health.ts). */
export const selfInstalled = [
	{ name: "Ollama", site: "https://ollama.com" },
	{ name: "LM Studio", site: "https://lmstudio.ai" },
];
