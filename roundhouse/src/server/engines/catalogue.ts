// The engines the hub knows, each checked against its project's own pages. docs/local-models.md has the table and
// what was left out, and why. `suits` is pure, so it is tested with machines nobody here has.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Fits, Machine, Tool } from "../../shared/engine.ts";
import type { Facts } from "./facts.ts";
import {
	type Backend,
	backendWords,
	cmakeMachine,
	install,
	libraries,
	llama,
	noWindows,
	type Recipe,
	which,
} from "./recipe.ts";

const fits: Fits = { ok: true, note: null };
const no = (note: string): Fits => ({ ok: false, note });
/** Whether a version like "26.4.1" is at least `least`. */
const since = (version: string, least: [number, number]) => {
	const [major = 0, minor = 0] = version.split(".").map(Number);
	return major > least[0] || (major === least[0] && minor >= least[1]);
};
const silicon = (on: Facts) => on.platform === "darwin" && on.arch === "arm64";

/** Why no NVIDIA card here will do, or null when one does. `cards` says which are meant. */
function nvidia(on: Facts, least: number, driver: number, cards: string): string | null {
	const able = on.nvidia.filter((card) => card.compute >= least);
	if (!able.length)
		return `Needs an NVIDIA card ${cards}${on.nvidia[0] ? `, and this machine has a ${on.nvidia[0].name}` : ""}`;
	if (able.every((card) => card.driver < driver))
		return `Needs NVIDIA's driver ${driver} or newer, and this machine has ${able[0]!.driver}`;
	return null;
}

const uv = (): Tool => ({
	name: "uv",
	found: which("uv") !== null,
	why: "Puts the engine's Python packages into a folder of their own.",
	get: "https://docs.astral.sh/uv/getting-started/installation/",
});
/** A machine as the page shows it, for an engine that isn't compiled here. */
const readyMade = (backend: Backend, words: string, has: boolean, tools: Tool[] = []): Machine => ({
	backend,
	backendWords: words,
	tools,
	canBuild: false,
	canRelease: has && tools.every((tool) => tool.found),
	releaseWords: has ? words : null,
});
const on = (platform: string, ...archs: string[]) =>
	process.platform === platform && archs.includes(process.arch);

const ik: Recipe = {
	...llama,
	id: "ik_llama.cpp",
	name: "ik_llama.cpp",
	repo: "https://github.com/ikawrakow/ik_llama.cpp",
	// It has no version tags to follow.
	follow: "branch:main",
	about:
		"A llama.cpp fork that is faster on processors, and with large models shared between card and memory.",
	site: "https://github.com/ikawrakow/ik_llama.cpp",
	needs: "Linux or a Mac, with AVX2 on Intel and AMD processors. Of graphics cards, only NVIDIA's.",
	notYet:
		"It uses no AMD, Intel or Apple graphics. Its README warns about Unsloth's files with _XL in the name.",
	tried: false,
	releases: () => [],
	machine: () => cmakeMachine(["cuda"], []),
	suits: (at) =>
		at.platform === "win32" ? noWindows : at.avx2 === false ? no("Needs a processor with AVX2") : fits,
};

const koboldFile = () =>
	on("linux", "x64") ? ["koboldcpp-linux-x64"] : on("darwin", "arm64") ? ["koboldcpp-mac-arm64"] : [];
const kobold: Recipe = {
	id: "koboldcpp",
	name: "KoboldCpp",
	repo: "https://github.com/LostRuins/koboldcpp",
	follow: "tag:v#.#*",
	about: "One file that runs GGUF models, popular for stories and characters. Nothing to compile.",
	make: "program",
	formats: ["gguf"],
	license: "AGPL-3.0",
	site: "https://github.com/LostRuins/koboldcpp",
	needs: "Linux on x64, or an Apple silicon Mac. A graphics card helps.",
	notYet: "The hub uses it for chat only, not for its own page, pictures or speech.",
	forks: false,
	tried: false,
	server: "koboldcpp",
	programs: ["koboldcpp"],
	version: ["--version"],
	// The file is 0.7 GB and unpacks itself each time it starts.
	roomBytes: () => 3e9,
	releases: koboldFile,
	release: /^koboldcpp-(linux-x64|mac-arm64)$/,
	releaseIs: "program",
	machine: async () =>
		on("darwin", "arm64")
			? readyMade("metal", backendWords.metal, true)
			: readyMade("cuda", "the graphics card if there is one, or the processor", koboldFile().length > 0),
	suits: (at) =>
		at.platform === "win32"
			? noWindows
			: silicon(at) || (at.platform === "linux" && at.arch === "x64")
				? fits
				: no("Needs Linux on an x64 processor, or an Apple silicon Mac"),
	env: () => ({}),
	start: ({ model, port, key, context, facts }) => ({
		args: [
			...["--model", model, "--host", "127.0.0.1", "--port", String(port)],
			...["--contextsize", String(Math.min(524_288, Math.max(256, context)))],
			...["--skiplauncher", "--quiet", "--jinja"],
			...(facts.nvidia.length ? ["--usecuda"] : facts.amd ? ["--usevulkan"] : []),
		],
		env: { KCPP_PASSWORD: key },
		// It listens only after loading, and this address needs no key.
		ready: "/api/extra/version",
	}),
};

const wheel = () =>
	on("linux", "x64")
		? ["-cp311-abi3-manylinux_2_28_x86_64.whl"]
		: on("linux", "arm64")
			? ["-cp311-abi3-manylinux_2_28_aarch64.whl"]
			: [];
const vllm: Recipe = {
	id: "vllm",
	name: "vLLM",
	repo: "https://github.com/vllm-project/vllm",
	// Without the release candidates.
	follow: "tag:v#.#.#",
	about: "Runs models as their makers publish them, and answers many requests at once.",
	make: "python",
	formats: ["safetensors"],
	license: "Apache-2.0",
	site: "https://docs.vllm.ai",
	needs: "Linux with an NVIDIA card of the RTX 20 series or newer.",
	notYet: "The hub doesn't set it up for AMD, Intel or Apple graphics, or for GGUF files.",
	forks: false,
	tried: false,
	server: ".venv/bin/vllm",
	programs: [],
	version: ["--version"],
	// PyTorch, NVIDIA's libraries and the prepared kernels. A guess.
	roomBytes: () => 30e9,
	releases: wheel,
	// The ones for processors and Intel cards say so after a plus sign.
	release: /^vllm-\d+\.\d+\.\d+(\.post\d+)?-cp311-abi3-manylinux_2_28_(x86_64|aarch64)\.whl$/,
	releaseIs: "file",
	machine: async () =>
		readyMade("cuda", backendWords.cuda, wheel().length > 0, [
			uv(),
			{
				name: "C++ compiler",
				found: ["g++", "c++"].some((name) => which(name)),
				why: "vLLM compiles some parts for your card when it starts.",
				get: install({ apt: "build-essential", dnf: "gcc-c++", pacman: "base-devel", brew: "gcc" }),
			},
		]),
	suits: (at) => {
		if (at.platform !== "linux") return no("Needs Linux with an NVIDIA card");
		const why = nvidia(at, 7.5, 580, "of the RTX 20 series or newer");
		return why ? no(why) : fits;
	},
	// The project's own way for a release: its wheel pins PyTorch, and this index has that build for CUDA 13.
	finish: ({ path, file }) => {
		const python = join(path, ".venv/bin/python");
		return [
			{
				words: "Making a Python environment",
				command: "uv",
				args: ["venv", "--python", "3.12", join(path, ".venv")],
			},
			{
				words: "Installing vLLM and what it needs",
				command: "uv",
				args: ["pip", "install", "--python", python, "--torch-backend=cu130", file],
			},
			{
				words: "Getting the prepared kernels",
				command: join(path, ".venv/bin/vllm"),
				args: ["download-kernels"],
			},
		];
	},
	env: () => ({ HF_HUB_OFFLINE: "1", VLLM_NO_USAGE_STATS: "1" }),
	// Its own key guards only some of its addresses (docs/usage/security.md), so it isn't on the network at all.
	socket: true,
	start: ({ model, socket, context, alias }) => ({
		args: [
			...["serve", model, "--uds", socket, "--served-model-name", alias],
			// Never the older files, which can run code when they are read.
			...["--max-model-len", String(context), "--load-format", "safetensors"],
		],
	}),
};

const splash: Recipe = {
	id: "splash",
	name: "Splash",
	repo: "https://github.com/incoai/splash",
	follow: "tag:#.#.#",
	about: "Made for Apple silicon, and tuned for a short list of model families.",
	make: "program",
	formats: ["gguf", "mlx"],
	license: "Apache-2.0",
	site: "https://github.com/incoai/splash",
	needs: "An Apple M3 or newer with macOS 26.4 or later.",
	notYet:
		"It runs only the families its docs list, such as Qwen 3.8 27B. The small draft model it needs beside them has to be in Hugging Face's own cache already.",
	forks: false,
	tried: false,
	// Its archive has a Python of its own and no command. This is how the project's Homebrew formula starts it.
	server: "python/bin/python3",
	programs: [],
	version: ["-s", "-u", "install/launcher.py", "--version"],
	roomBytes: () => 2e9,
	releases: () => (on("darwin", "arm64") ? ["-arm64-macos26.tar.gz"] : []),
	release: /^splash-\d+\.\d+\.\d+-arm64-macos26\.tar\.gz$/,
	machine: async () => readyMade("metal", backendWords.metal, on("darwin", "arm64")),
	suits: (at) =>
		!silicon(at)
			? no("Needs an Apple silicon Mac")
			: /\bM[12]\b/.test(at.chip ?? "")
				? no("Needs an Apple M3 or newer")
				: at.macos && !since(at.macos, [26, 4])
					? no(`Needs macOS 26.4 or later, and this Mac has ${at.macos}`)
					: fits,
	env: (path) => ({
		SPLASH_DATA_DIR: join(dirname(path), "data"),
		// Where a person keeps the draft models, when that isn't the usual place.
		...Object.fromEntries(
			["HF_HOME", "HF_HUB_CACHE"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
		),
	}),
	start: ({ path, model, port, key, context, alias }) => ({
		args: [
			...["-s", "-u", join(path, "install/launcher.py"), "serve"],
			...["--model", `local/${alias}`, "--model-dir", model],
			...["--host", "127.0.0.1", "--port", String(port), "--max-context", String(context)],
			...["--no-webui", "--offline"],
		],
		env: { SPLASH_API_KEY: key },
		// Its /health answers before the model is there.
		ready: "/ready",
		model: `local/${alias}`,
	}),
	picky: true,
};

/** Where CUDA 13's cuBLAS is. NVIDIA's own installer doesn't tell the system about its folder. */
const cublas = () =>
	["/usr/local/cuda/lib64", ...libraries].find((folder) => existsSync(join(folder, "libcublas.so.13")));
const basalt: Recipe = {
	id: "basalt",
	name: "Basalt",
	repo: "https://github.com/jesdga95/basalt",
	follow: "tag:v#.#.#",
	about: "Made for the RTX 50 series, for large models that share the card with memory and disk.",
	make: "python",
	formats: ["basalt"],
	license: "MIT",
	site: "https://github.com/jesdga95/basalt",
	needs: "Linux with an NVIDIA card of the RTX 50 series, and CUDA 13.",
	notYet:
		"It runs only its own .basalt files. The hub doesn't download those: get one from huggingface.co/jesdga.",
	forks: false,
	tried: false,
	server: "bin/basalt",
	programs: [],
	version: ["--version"],
	roomBytes: () => 3e9,
	releases: () => (on("linux", "x64") ? ["-linux-x64.tar.gz"] : []),
	release: /^basalt-v\d+\.\d+\.\d+-linux-x64\.tar\.gz$/,
	machine: async () =>
		readyMade("cuda", backendWords.cuda, on("linux", "x64"), [
			uv(),
			{
				name: "CUDA 13",
				found: cublas() !== undefined,
				why: "Basalt uses its cuBLAS library.",
				get: "https://developer.nvidia.com/cuda-downloads",
			},
		]),
	suits: (at) => {
		if (at.platform !== "linux" || at.arch !== "x64")
			return no("Needs Linux on an x64 processor with an NVIDIA card of the RTX 50 series");
		const why = nvidia(at, 12, 580, "of the RTX 50 series");
		if (why) return no(why);
		return at.glibc && !since(at.glibc, [2, 38])
			? no(`Needs a newer Linux, with glibc 2.38 or later. This one has ${at.glibc}`)
			: fits;
	},
	// As its docs/install.md says, held to the versions in the release's own uv.lock.
	finish: () => [{ words: "Installing its Python packages", command: "uv", args: ["sync", "--locked"] }],
	env: (): Record<string, string> => {
		const folder = cublas();
		return folder ? { LD_LIBRARY_PATH: folder } : {};
	},
	start: ({ model, port, keyFile, context, alias }) => ({
		args: [
			...["serve", model, "--host", "127.0.0.1", "--port", String(port), "--api-key-file", keyFile],
			// Otherwise /health says yes while the model loads.
			...["--health-loading", "503", "--alias", alias, "--max-context", String(context)],
		],
	}),
	spills: true,
};

const strataFile = () =>
	on("linux", "x64")
		? ["-linux-x86_64.tar.gz"]
		: on("linux", "arm64")
			? ["-linux-aarch64.tar.gz"]
			: on("darwin", "arm64")
				? ["-macos-arm64.tar.gz"]
				: [];
const strata: Recipe = {
	id: "strata",
	name: "Strata",
	repo: "https://github.com/Niko1221/Strata",
	follow: "tag:v#.#.#",
	about: "Runs a few very large models on one ordinary graphics card, by sharing them with memory and disk.",
	make: "program",
	formats: ["strata"],
	license: "MIT",
	site: "https://github.com/Niko1221/Strata",
	needs:
		"An NVIDIA card from the GTX 10 series on, an AMD card from the RX 6000 series on, or an Apple silicon Mac with macOS 15.",
	notYet:
		"Strata prepares each model itself: set one up with Strata's own app or terminal, then give the hub the strata-….json file that made. Intel Arc cards need Strata's own guide.",
	forks: false,
	tried: false,
	server: "bin/strata",
	programs: [],
	version: ["--version"],
	// The part for the graphics card comes on top of the archive. A guess.
	roomBytes: () => 8e9,
	releases: strataFile,
	release: /^strata-control-\d+\.\d+\.\d+(\.\d+)?-(linux-x86_64|linux-aarch64|macos-arm64)\.tar\.gz$/,
	machine: async () =>
		on("darwin", "arm64")
			? readyMade("metal", backendWords.metal, true)
			: readyMade("cuda", "the graphics card", strataFile().length > 0),
	suits: (at) => {
		if (at.platform === "win32") return noWindows;
		if (at.platform === "darwin")
			return !silicon(at)
				? no("Needs an Apple silicon Mac")
				: at.macos && !since(at.macos, [15, 0])
					? no(`Needs macOS 15 or later, and this Mac has ${at.macos}`)
					: fits;
		const why = nvidia(at, 6, 575.51, "from the GTX 10 series on, or an AMD card from the RX 6000 series on");
		if (!why) return fits;
		return at.amd && !at.nvidia.length
			? { ok: true, note: "Needs an RX 6000 or newer. The hub can't tell which AMD card this is" }
			: no(why);
	},
	// The archive has no engine in it. Strata fetches the one for this card and checks its own signature on it.
	finish: ({ path }) => [
		{
			words: "Getting Strata's engine for this card",
			command: join(path, "bin/strata"),
			args: ["update", "--no-control", "--want-engine", "--yes"],
		},
	],
	// Apart from a Strata the person has: neither may update or remove the other's engine.
	env: (path) => ({
		STRATA_COMPONENTS_DIR: join(path, "own/components"),
		STRATA_DATA_DIR: join(path, "own/data"),
		STRATA_RUNTIME_DIR: join(path, "own/run"),
		XDG_STATE_HOME: join(path, "own/state"),
		XDG_CONFIG_HOME: join(path, "own/config"),
	}),
	start: ({ model, port, key }) => ({
		args: ["serve", "--config", model, "--host", "127.0.0.1", "--port", String(port), "--offline"],
		env: { STRATA_API_KEY: key },
	}),
	picky: true,
	spills: true,
};

/** llama.cpp first: it is what the hub recommends. */
export const recipes = new Map<string, Recipe>(
	[llama, ik, kobold, vllm, splash, basalt, strata].map((recipe) => [recipe.id, recipe]),
);
