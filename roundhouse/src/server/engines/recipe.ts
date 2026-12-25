// How an engine is built, and whether this machine can. A fork uses the same recipe with another address.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import type { Machine, RecipeInfo, Tool } from "../../shared/engine.ts";
import { Failed } from "./process.ts";

export type Backend = Machine["backend"];
export type Step = { words: string; command: string; args: string[] };
export type Recipe = RecipeInfo & {
	/** The program that answers, and all programs to keep once built. */
	server: string;
	programs: string[];
	/** Free disk a build needs while it runs. */
	roomBytes(backend: Backend): number;
	machine(): Promise<Machine>;
	/** Commands that build `source`. Children get no shell, so nothing here is ever parsed by one. */
	steps(at: { source: string; backend: Backend; jobs: number }): Step[];
	/** Where the built programs are, from `source`. */
	built: string;
	/** The end of the name of the project's own release file for this machine, best first. */
	releases(): string[];
	/** Arguments that make the program say its version and stop. */
	version: string[];
};

/** The folders programs are looked for in: PATH, and where CUDA puts its own without telling PATH. */
export const searchPath = () =>
	[...(process.env.PATH ?? "").split(delimiter).filter(Boolean), "/usr/local/cuda/bin"].join(delimiter);

export function which(name: string): string | null {
	for (const folder of searchPath().split(delimiter)) {
		try {
			const path = join(folder, name);
			accessSync(path, constants.X_OK);
			return path;
		} catch {}
	}
	return null;
}

const works = async (command: string, args: string[]) => {
	try {
		await promisify(execFile)(command, args, { timeout: 5000 });
		return true;
	} catch {
		return false;
	}
};

/** How to install something, in the words of this machine's own package manager. */
function install(packages: { apt: string; dnf: string; pacman: string; brew: string }): string {
	if (process.platform === "darwin") return `brew install ${packages.brew}`;
	if (which("apt-get")) return `sudo apt install ${packages.apt}`;
	if (which("dnf")) return `sudo dnf install ${packages.dnf}`;
	if (which("pacman")) return `sudo pacman -S ${packages.pacman}`;
	return `Install ${packages.apt} with your system's package manager.`;
}

/** Where Linux keeps its libraries. */
const libraries = ["/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu", "/usr/lib64", "/usr/lib"];

const backendWords: Record<Backend, string> = {
	cuda: "NVIDIA graphics card, through CUDA",
	metal: "Apple graphics, through Metal",
	vulkan: "graphics card, through Vulkan",
	cpu: "processor only",
};

async function llamaMachine(): Promise<Machine> {
	if (process.platform === "win32")
		return {
			backend: "cpu",
			backendWords: backendWords.cpu,
			tools: [],
			canBuild: false,
			canRelease: false,
			releaseWords: null,
		};
	const mac = process.platform === "darwin";
	const nvidia = !mac && which("nvidia-smi") !== null && (await works("nvidia-smi", ["-L"]));
	const nvcc = which("nvcc") !== null;
	const sdk = process.env.VULKAN_SDK;
	// What docs/build.md asks for: the headers, the loader to link with, and Python for the shader compiler it builds.
	const vulkan =
		!mac &&
		["/usr/include", sdk && join(sdk, "include")].some(
			(folder) => folder && existsSync(join(folder, "vulkan/vulkan.h")),
		) &&
		[...libraries, sdk && join(sdk, "lib")].some(
			(folder) => folder && existsSync(join(folder, "libvulkan.so")),
		) &&
		which("python3") !== null;
	const backend: Backend =
		mac && process.arch === "arm64" ? "metal" : nvidia && nvcc ? "cuda" : vulkan ? "vulkan" : "cpu";
	const compiler = mac
		? await works("xcode-select", ["-p"])
		: ["c++", "g++", "clang++"].some((name) => which(name));
	const all = (name: string) => ({ apt: name, dnf: name, pacman: name, brew: name });
	const tools: Tool[] = [
		{ name: "git", found: which("git") !== null, why: "Follows the repository.", get: install(all("git")) },
		{
			name: "CMake",
			found: which("cmake") !== null,
			why: "Runs the build.",
			get: install(all("cmake")),
		},
		{
			name: "C++ compiler",
			found: compiler,
			why: "Builds the engine.",
			get: mac
				? "xcode-select --install"
				: install({ apt: "build-essential", dnf: "gcc-c++ make", pacman: "base-devel", brew: "gcc" }),
		},
	];
	const canBuild = tools.every((tool) => tool.found);
	if (nvidia && !nvcc) {
		tools.push({
			name: "CUDA toolkit",
			found: false,
			why: `There is an NVIDIA card, but without the toolkit a build uses ${
				vulkan ? "Vulkan instead" : "the processor only, which is much slower"
			}.`,
			get: "https://developer.nvidia.com/cuda-downloads",
		});
	} else if (backend === "cpu" && !mac && existsSync("/dev/dri/renderD128")) {
		tools.push({
			name: "Vulkan",
			found: false,
			why: "There is a graphics card, but without Vulkan's files a build uses the processor only.",
			get: install({
				apt: "libvulkan-dev python3",
				dnf: "vulkan-headers vulkan-loader-devel python3",
				pacman: "vulkan-headers vulkan-icd-loader python",
				brew: "",
			}),
		});
	}
	const ready = llama.releases()[0];
	return {
		backend,
		backendWords: backendWords[backend],
		tools,
		canBuild,
		canRelease: ready !== undefined,
		releaseWords: !ready
			? null
			: backendWords[ready.includes("macos") ? "metal" : ready.includes("vulkan") ? "vulkan" : "cpu"],
	};
}

/** Older versions compile their shaders with the system's glslc. Newer ones build their own compiler. */
const needsGlslc = (source: string) =>
	["ggml/src/ggml-vulkan/CMakeLists.txt", "ggml/src/CMakeLists.txt"].some((name) => {
		const path = join(source, name);
		return existsSync(path) && /find_package\(Vulkan[^)]*glslc[^)]*REQUIRED/.test(readFileSync(path, "utf8"));
	});

export const llama: Recipe = {
	id: "llama.cpp",
	name: "llama.cpp",
	repo: "https://github.com/ggml-org/llama.cpp",
	// The project tags a commit on master after each change to its code.
	follow: "tag:b#",
	about: "Runs GGUF models on nearly any processor or graphics card.",
	server: "llama-server",
	programs: ["llama-server", "llama-bench"],
	// Measured for the processor: 0.4 GB. Kernels for graphics cards are far larger, and that is a guess.
	roomBytes: (backend) => (backend === "cpu" || backend === "metal" ? 2e9 : 6e9),
	version: ["--version"],
	built: "build/bin",
	machine: llamaMachine,
	steps({ source, backend, jobs }) {
		const on = { cuda: "GGML_CUDA", metal: "GGML_METAL", vulkan: "GGML_VULKAN", cpu: null }[backend];
		const build = join(source, "build");
		// Forks from before 2025 keep the server among the examples.
		const oldTree = !existsSync(join(source, "tools/server")) && existsSync(join(source, "examples/server"));
		if (backend === "vulkan" && which("glslc") === null && needsGlslc(source))
			throw new Failed(
				`This version needs one more program to build for Vulkan, glslc. ${install({ apt: "glslc", dnf: "glslc", pacman: "shaderc", brew: "shaderc" })}`,
			);
		return [
			{
				words: "Setting up the build",
				command: "cmake",
				args: [
					"-S",
					source,
					"-B",
					build,
					...(which("ninja") ? ["-G", "Ninja"] : []),
					"-DCMAKE_BUILD_TYPE=Release",
					// One program that can be moved, instead of ten libraries that expect the source folder.
					"-DBUILD_SHARED_LIBS=OFF",
					"-DLLAMA_BUILD_TESTS=OFF",
					`-DLLAMA_BUILD_EXAMPLES=${oldTree ? "ON" : "OFF"}`,
					"-DLLAMA_BUILD_SERVER=ON",
					// We have our own page. This one would be downloaded during the build.
					"-DLLAMA_BUILD_UI=OFF",
					"-DLLAMA_USE_PREBUILT_UI=OFF",
					"-DLLAMA_OPENSSL=OFF",
					...(on ? [`-D${on}=ON`] : []),
					// Metal is on by itself on every Mac, also where we said "processor only".
					...(process.platform === "darwin" && !on ? ["-DGGML_METAL=OFF"] : []),
				],
			},
			{
				words: "Building",
				command: "cmake",
				args: ["--build", build, "--parallel", String(jobs), "--target", "llama-server", "llama-bench"],
			},
		];
	},
	releases() {
		if (process.platform === "darwin") return process.arch === "arm64" ? ["-bin-macos-arm64.tar.gz"] : [];
		if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch)) return [];
		const plain = `-bin-ubuntu-${process.arch}.tar.gz`;
		const loader = libraries.some((folder) => existsSync(join(folder, "libvulkan.so.1")));
		const card = existsSync("/dev/nvidia0") || existsSync("/dev/dri/renderD128");
		return loader && card ? [`-bin-ubuntu-vulkan-${process.arch}.tar.gz`, plain] : [plain];
	},
};

export const recipes = new Map<string, Recipe>([[llama.id, llama]]);

/** Leaves the person's machine usable: not every core, and about 2 GB of memory for each compiler. */
export const jobs = () =>
	Math.max(1, Math.min(availableParallelism() - 1, Math.floor(totalmem() / 2 ** 31), 32));
