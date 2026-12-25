# Local models

How the hub runs model files on this machine. The code is in `src/server/engines`: `files` (what is here, downloads), `hf` (Hugging Face), `gguf` (a file's header), `machine` and `fit` (memory), `args` (what may be set), `server` (one process), `runner` (which ones run).

## What happens to a request

`dispatch` borrows the model's server from the runner. If it isn't running, the page is told so (`waiting`), and the runner makes room, starts it and waits until it has loaded. After 15 minutes without a request it is stopped (setting `local_idle_minutes`, 0 for never).

- **Memory**: two models run at once only if both fit. An idle one makes room, the one unused longest first. A busy one finishes its answers, and gets no new ones.
- **Crashes**: it starts again once. After a second crash within ten minutes, or when the engine refuses the file, the model is marked as failed with the reason from its log. Requests try it again after ten minutes, a person can at any time.
- **A new build or new settings**: answers in progress finish on the old server; the next request gets a new one.
- **Nothing is left behind**: each server has a small guard process that ends it the moment the hub is gone, also after `kill -9`. If that failed too (Windows has no guard), the next start finds the server by its pid file and stops it, if the command, model and port are the same.
- **Nobody else gets in**: servers listen on 127.0.0.1, on a random port, with a random key, and get none of the hub's keys in their environment.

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
