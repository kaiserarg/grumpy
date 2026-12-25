# Local models

How the hub runs model files on this machine. The code is in `src/server/engines`: `files` (what is here, downloads), `hf` (Hugging Face), `gguf` (a file's header), `machine` and `fit` (memory), `args` (what may be set), `server` (one process), `runner` (which ones run); and for engines `catalogue` (which ones there are), `facts` (what this machine is), `follow`, `upstream`, `recipe`, `build`, `builds`, `release`, `trial` and `gate`. `folder` reads models that aren't GGUF.

## What happens to a request

`dispatch` borrows the model's server from the runner. If it isn't running, the page is told so (`waiting`), and the runner makes room, starts it and waits until it has loaded. After 15 minutes without a request it is stopped (under Model files on the Models page, also "Never").

- **Memory**: two models run at once only if both fit. An idle one makes room, the one unused longest first. A busy one finishes its answers, and gets no new ones.
- **Crashes**: it starts again once. After a second crash within ten minutes, or when the engine refuses the file, the model is marked as failed with the reason from its log. Requests try it again after ten minutes, a person can at any time.
- **A new build or new settings**: answers in progress finish on the old server; the next request gets a new one.
- **Nothing is left behind**: each server has a small guard process that ends it, with everything it started, the moment the hub is gone, also after `kill -9`. If that failed too (Windows has no guard), the next start finds the server by its pid file and stops it, if the command, model and port are the same.
- **Nobody else gets in**: servers listen on 127.0.0.1, on a random port, with a random key, and get none of the hub's keys in their environment. The key is passed in a file only you can read, deleted once the model has loaded, because some forks don't read it from the environment. An engine that answers without the key is stopped. vLLM asks for its key on some of its addresses only, so it listens on a socket file in a folder only you can open, and the hub asks for the key in front of it.

## Engines

An engine is a git repository the hub follows. "Add an engine" offers the ones below that this machine can run, and says of the others why not.

| Engine                                                               | Made here as                         | Runs                                           | Good for                                                    | Needs                                                                                                  | License    | Run by us                                                     |
| -------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp), or a fork        | CMake build, or its release          | GGUF                                           | nearly any machine                                          | Linux or a Mac                                                                                         | MIT        | yes, see below                                                |
| [ik_llama.cpp](https://github.com/ikawrakow/ik_llama.cpp), or a fork | CMake build of `main`                | GGUF                                           | processors, and large models shared between card and memory | AVX2 on x64. Of graphics cards only NVIDIA's                                                           | MIT        | not from this list. One commit was built as a fork, see below |
| [KoboldCpp](https://github.com/LostRuins/koboldcpp)                  | its release, one program             | GGUF                                           | stories and characters                                      | Linux x64 or Apple silicon                                                                             | AGPL-3.0   | no                                                            |
| [vLLM](https://github.com/vllm-project/vllm)                         | its release, in a Python environment | folders of safetensors                         | many requests at once                                       | Linux, NVIDIA with compute capability 7.5 (RTX 20 series) or newer, driver 580, `uv`, a C++ compiler   | Apache-2.0 | no                                                            |
| [Splash](https://github.com/incoai/splash)                           | its release                          | GGUF and MLX folders, of the families it knows | Apple silicon                                               | Apple M3 or newer, macOS 26.4                                                                          | Apache-2.0 | no                                                            |
| [Basalt](https://github.com/jesdga95/basalt)                         | its release, and `uv sync --locked`  | its own `.basalt` files                        | large models on an RTX 50                                   | Linux x64 with glibc 2.38, NVIDIA RTX 50 series, driver 580, CUDA 13's cuBLAS, `uv`                    | MIT        | no                                                            |
| [Strata](https://github.com/Niko1221/Strata)                         | its release, and `strata update`     | models that Strata has set up                  | very large models on one card                               | NVIDIA GTX 10 series or newer with driver 575.51, AMD RX 6000 or newer, or Apple silicon with macOS 15 | MIT        | no                                                            |

"No" means that nobody has run it with the hub. Its commands, file names and needs were read in the project's own repository on 25 December 2026 (llama.cpp's apart: vLLM v0.36.0, Splash 1.9.2, Basalt v0.11.0, Strata v0.2.43, KoboldCpp v1.127.1, ik_llama.cpp e311981), and the tests start a small stand-in the way each one is started.

What isn't there yet:

- **vLLM**: AMD, Intel and Apple graphics need other packages. GGUF needs a plugin of its own. It takes most of the card's memory by itself, which the hub's estimate doesn't know. The disk space it needs is a guess.
- **Splash**: a model outside its list is refused by Splash. The draft model that goes with each has to be in Hugging Face's cache already, because it is started with `--offline`; if it isn't, Splash says which one is missing.
- **Basalt**: the hub doesn't search or download `.basalt` files. They are at [huggingface.co/jesdga](https://huggingface.co/jesdga); then "Use a file I have". The arm64 release (for the DGX Spark) isn't offered.
- **Strata**: set a model up with Strata's own app or terminal, then give the hub the `strata-….json` that this wrote. The hub doesn't start that setup, because when it doesn't recognise a file it chooses and downloads a model of its own, of up to 120 GB. Only configurations that use Strata's own engine are taken: the file names the program to start. The part for the graphics card is fetched and checked by Strata, not by the hub. Which AMD card a machine has isn't recognised.
- **KoboldCpp**: no Linux arm64 file is published.
- **llama.cpp's settings** (threads, cache types and so on) can be set for llama.cpp and its forks only.

[Ollama](https://ollama.com) and [LM Studio](https://lmstudio.ai) install and update themselves. The hub doesn't build them; it finds them while they run.

Left out: [mlx-lm](https://github.com/ml-explore/mlx-lm), whose server has no key at all and lets any page use it; [SGLang](https://github.com/sgl-project/sglang), whose README installs it with pre-releases allowed and says that this isn't the build it is tested with (the command for that one wasn't confirmed); [TabbyAPI](https://github.com/theroyallab/tabbyAPI), which publishes no releases or version tags; [llamafile](https://github.com/mozilla-ai/llamafile), which is llama.cpp in another package; and whisper.cpp, which doesn't chat.

In the row of each model file you choose what runs it:

- **Automatic**: an engine that runs this format and has a build in use. llama.cpp comes first, then the one that was added first; Splash and Strata, which know only some models, come last.
- **An engine**: the build it has in use, also after that changes. One that doesn't run the format is refused.
- **One build**: stays on it, and the hub keeps that build.

Besides GGUF files, "Use a file I have" takes a folder with `config.json` and `.safetensors` files, an MLX folder, a `.basalt` file and a `strata-….json`.

A build is made next to the one in use, and then tried against it: the same model, the same three questions and a measurement, twice each, in turns. "Use it" switches, "Go back to it" switches back. A difference under a tenth counts as the same.

For llama.cpp:

|                                              | Built here with                    | Ready-made file from GitHub                                            |
| -------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------- |
| Linux, processor                             | CMake                              | `ubuntu-x64`, `ubuntu-arm64`                                           |
| Linux, NVIDIA with `nvcc`                    | `-DGGML_CUDA=ON`                   | the Vulkan or the processor one. Upstream's CUDA files aren't used yet |
| Linux, Vulkan's headers, loader and Python 3 | `-DGGML_VULKAN=ON`                 | `ubuntu-vulkan-x64`, `ubuntu-vulkan-arm64`                             |
| Mac, Apple silicon                           | `-DGGML_METAL=ON`                  | `macos-arm64`                                                          |
| Mac, Intel                                   | processor only, `-DGGML_METAL=OFF` | none                                                                   |
| Windows                                      | not yet                            | not yet                                                                |

On Windows, use Ollama or LM Studio; the hub looks for them by itself.

### What was run, and what wasn't

On 25 December 2026, on Linux x64 with 4 shared cores, no graphics card, GCC 13 and Qwen3 0.6B Q8_0, in a running hub:

- Followed `ggml-org/llama.cpp`, built b13690 and b13710 from source, tried them, switched a loaded model to the new one, went back, and pinned the model to one build. Each answer named the commit that was expected. A finished build takes 36 MB, and its source and object files about 0.4 GB while it is made. With two compilers at low priority on a busy machine a build took 15 to 30 minutes.
- Cancelled a build half way, and killed the hub (`kill -9`) during another. After the cancel nothing was left. After the kill the compilers went on until the hub started again, which stopped them and removed what was half done.
- Killed the hub with a model loaded: its server was gone within a second. Crashed the server twice (`SIGSEGV`): it came back once, then the model was marked as failed with the reason.
- Left a model alone for the idle time: it was unloaded.
- Tried a repository without a server (`ggml-org/whisper.cpp`): the build fails.
- Built the fork `ikawrakow/ik_llama.cpp` at 0a394f92f, chose it for the model, and got a right answer from it. Asked without the key it refused. It takes 105 MB, and more than half an hour to build.

Not run: CUDA, Vulkan, Metal, macOS, arm64, and downloading a ready-made release from GitHub (GitHub's API wasn't reachable; tests use a stand-in). Their options and file names were compared with upstream's `docs/build.md`, CMake files and `release.yml` at commit 5090ef2. The room on the disk that builds for graphics cards need is a guess.

## The memory estimate

From the file's header: its size, plus the word table once more when the model has none for output; the context cache per layer, which knows sliding windows, shared layers and layers with a state of fixed size; and working memory, from a formula that was fitted to llama.cpp's own report.

Compared with what llama.cpp (commit 5090ef2, processor only) reports, by `LAB=1 pnpm vitest run test/server/fit.test.ts`:

| Model             | Context | Estimate | Reported | Off by |
| ----------------- | ------- | -------- | -------- | ------ |
| Qwen3 0.6B Q8_0   | 4,096   | 1305 MB  | 1305 MB  | 0%     |
| Qwen3 0.6B Q8_0   | 16,384  | 2661 MB  | 2661 MB  | 0%     |
| Qwen3 1.7B Q4_K_M | 4,096   | 1860 MB  | 1806 MB  | +3%    |
| Qwen3 1.7B Q4_K_M | 16,384  | 3216 MB  | 3162 MB  | +2%    |

Not checked against a real server: graphics cards, macOS, mixture-of-experts models, and models with sliding windows or a fixed state. For an architecture we don't know, the cache is counted in full, which is too much rather than too little.

## A small model as an agent

Measured with Qwen3 1.7B (Q4_K_M, thinking off, at most 10 steps) by `LAB=~/lab node scripts/edit-bench.ts MODEL.gguf 3`: eight tiny tasks in files of about 20 lines, such as adding a function or renaming one, three times each. "Right" means that a hidden check and the project's own checks pass and no function is missing.

|                                 | Before     | Now       |
| ------------------------------- | ---------- | --------- |
| Right                           | 4 of 24    | 9 of 24   |
| A function was lost             | 5          | 1         |
| Edits refused or not fitting    | 132 of 162 | 83 of 114 |
| Said it was done, and it wasn't | 0          | 6         |

What changed: files are shown without line numbers to models of the lowest tier, which copied them into their edits; an edit that drops a function, adds it twice or leaves a brace open is refused; line breaks written out as `\n` are made real; and answers say what to do next. The messages were written while watching this model on these tasks, so other models and real projects may gain less.

A model this small is still wrong more often than right, and now that it gets to the end it also says "done" when it isn't. Give a project checks, and keep "a person looks first" on.
