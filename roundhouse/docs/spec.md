# Roundhouse

_A roundhouse is where a railway keeps its engines: every one in its own stall, around a turntable that sends the right one out._

One place for every language model you use, on your machine and in the cloud. It runs on your computer (`pnpm start`, then http://127.0.0.1:4100), keeps its data in one SQLite file, and has no account and no telemetry.

## Who it's for, and what they do with it

A developer with a couple of subscriptions, a few API keys and a machine that can run small models. Three jobs:

1. **"Just answer me."** Open Chat, type, get a good answer from the right model without thinking about which.
2. **"Don't let me run out, and don't waste it."** See what is used and left across everything, and have the hub pace itself.
3. **"Get this done while I'm away."** Put tasks on the board; a team of agents claims them, builds, checks and lands them, and what they learn is still there tomorrow.

## What it has

### Chat

Plain. A list of conversations, a message box, streaming answers, stop, copy, try again, and a model menu that starts on **Auto**. Under each answer, one quiet line: which model, why, what it cost. No plugins, no personas, no artifacts.

### Models

- **Cloud**: Anthropic, OpenAI, Google Gemini, OpenRouter, and any OpenAI-compatible address. Prices and limits come from a catalog that updates from OpenRouter's public list, and can be corrected by hand.
- **Local**: Ollama, LM Studio, vLLM or anything OpenAI-compatible that is already running is found by itself. Models can also be downloaded from Hugging Face (GGUF) and run on our own engines.
- **Fit**: for each local model, whether it fits this machine's memory, before downloading it.
- **Plans**: Claude Code and Codex, signed in with your own subscription, can work on tasks through their own command-line programs. The hub never reads or copies their sign-in.

### Engines, connected to git

"Local models can choose git connected upstream engines", read as: a local model runs on an **engine**, and an engine is a git repository the hub follows.

- There is a catalogue to pick from: llama.cpp, ik_llama.cpp, KoboldCpp, vLLM, Splash, Basalt and Strata, and forks of the first two. It shows which ones this machine can run, and why not the others. Only llama.cpp has been run with the hub by its makers, and the page says so. Ollama and LM Studio install themselves and are only found. [local-models.md](local-models.md) has the table.
- An engine is built from source, or taken from the project's own release after its checksum was compared, or installed from that release into a Python environment of its own.
- An engine has a repository, a branch or tag to follow, a build recipe, and any number of **builds**, each from one commit.
- The hub checks upstream, shows what is new, and builds in the background, next to the one in use.
- A new build has to earn its place: it runs the same prompts as the current build (does it start, are answers sane, tokens per second). Better or equal can be promoted, by hand or by itself. Going back is one click, because the old build is still there.
- Each engine runs certain formats: GGUF files, folders of safetensors, MLX folders, or its own. A model only goes to an engine that runs its format, llama.cpp first unless a person chose another.
- Each model picks an engine and may pin a build: a model that needs a fork stays on the fork.
- Building runs that repository's code on your machine. Adding an engine says so and asks.

### Routing

A request says what it needs. The router removes models that can't do it, scores the rest, and records why.

- **Must**: context length, images, tools, "never leaves this machine", key present, quota left, provider healthy.
- **Score**: how well this model has done at this kind of work _for you_, cost, speed, quota pressure, and staying with the same model in a conversation so its prompt cache is reused. Weights come from the mode.
- **Kinds of work**: quick question, writing, code edit, hard reasoning, long reading, extraction, agent step. Told apart by weights learned from written examples (`scripts/kinds.ts`), in under a millisecond, with no model call. A person can correct one, in Chat or under Settings, Routing, and requests like it are read that way from then on. They can also choose the model for a kind.
- **Learning**: each model starts from a prior (its price tier and size). Your thumbs, "try again with another model", and whether an agent's task landed update a Beta distribution per model and kind. Thompson sampling keeps trying alternatives a little, more when stakes are low.
- **When it fails**: errors, timeouts and rate limits fall back to the next best. An agent task that fails its checks twice moves up a tier.
- Every choice can be opened: who was considered, what ruled each out, the scores.

### Usage and quotas

- A **ledger** row per request: model, provider, tokens (cached ones apart), cost, time to first token, speed, who asked (chat, an app, a task), and why it was routed there.
- It also reads the session logs that Claude Code and Codex keep on this machine, so subscription use shows in the same place. Read only.
- A **quota** is a limit on a provider, model, project or everything: dollars, tokens or requests, per rolling 5 hours, day, week or month. Limits that providers report in response headers are picked up by themselves.
- **Auto modes** decide how to spend what is left:
  - **Auto** (default) forecasts each quota from its recent burn rate. On pace: normal. Going to run out before it resets: moves lighter work to cheaper or local models first and keeps the best models for hard work. A lot left shortly before a reset: uses the better models, since it would be lost anyway.
  - **Best** picks quality first. **Thrifty** picks cost first. **Local only** never leaves the machine. **Off** uses exactly the model chosen.
- At 100% a hard quota stops requests with a clear message. A soft one only warns.

### The board

A kanban board whose cards are worked by agents, modeled on `claudeagensh`: a team of equals, nobody hands out work.

- A **project** is a git repository on this machine. **Tasks** have a title, what "done" means, priority, and tasks they wait for. Columns: Ideas, Ready, Working, Review, Landed. "Stuck" is a mark on a card, not a column.
- Set how many agents may work at once. A free agent **claims** the best ready task (one holder, claims are exclusive and expire if the agent dies), and works in its own git worktree on its own branch.
- Agents share short typed **notes** through Crosstie, and can message each other.
- **Landing** is a queue: merge the target branch in, run the project's checks on the merged result, and only then merge, one at a time. Failing goes back to the agent with the output. Projects can ask for a person's look before landing (the default).
- **Who works**: the hub's own agent on any model that can call tools, chosen by the router, or Claude Code or Codex by their own command.
- A task's page shows the live transcript, the diff, checks, cost and what it learned.
- **Safety**: an agent writes only in its worktree. Commands run in a sandbox when the system has one (bubblewrap, sandbox-exec), with no network by default; otherwise each new command asks. Nothing is pushed anywhere without a person.
- **When**: a project's agents start at any time, between two times (at night), or only on use that would be lost: a limit that resets soon and has a lot left. What is running goes on to its end.
- **Repeating tasks** put a new task into Ready on chosen days at a time. If the one from last time isn't finished, that time is left out. What was missed while the hub was off is caught up on once.
- **All projects** is one page over every board: what waits for you, what happened in the last day or week with a line at your last visit, and what each project used.
- "Split this": a model proposes tasks from a goal, and you edit them before they go on the board.

### Notices

A hub that works while you are away has to be able to reach you. When a task needs a person, when agents have nothing left to do, and when a limit is used up, it shows a system notification on this machine, or sends one to an address you gave (ntfy, Slack, Mattermost, Discord). Things that happen together make one notice. Names and titles leave, code and what agents said don't.

### Memory

[Crosstie](../../crosstie/docs/design.md), a separate project in this repository. The board gives every agent what applies to its task, and only what changed since it last looked. The Memory page shows the graph, what holds on the current branch, what needs checking, and why.

**Views** are pages to read. A person asks something in their own words, a model answers from the memory, and the page can be saved. The memory stays the only truth: a view keeps its question and the facts it cites, not a copy to look after.

- Each statement names its facts, and a fact opens beside the page, where it can be corrected. A statement that names none is marked. What the memory doesn't answer is said in a part of its own.
- When a cited fact changes, the page says so at that statement, with what took its place. When something new was learned about the question, it says that too. One button asks the same question again.
- The model gets the facts closest to the question first, then the rest, up to about 10,000 tokens. It goes through `dispatch`, so limits, "local only" and the check for secrets apply. Agents never read views.
- Views are kept in the hub's database. The pages that chats save in Crosstie are kept there, and the two don't show each other's yet.
- A page is headings, paragraphs, lists, bold and code. Links, pictures and HTML stay text.

### For your other tools

- **One address for everything**: `http://127.0.0.1:4100/v1` speaks the OpenAI and the Anthropic protocol, so editors, scripts and Claude Code can use `auto` or any model, with quotas and the ledger applied. Each app gets its own key, and can have its own limits and mode.
- **MCP server**: tasks and memory, for any agent.

## What Brad didn't list, and we added

One address for other tools; reading Claude Code and Codex logs; the reset-aware mode; "never leaves this machine" as a rule; secrets caught before they go to a cloud model; does-it-fit for local models; engine trials before switching; landing queue with checks; a hard stop on spending; export and backup.

Left out on purpose: accounts and teams, plugins, image and voice, fine-tuning, a hosted version.

## Safety rules for the code

This program runs commands and holds keys, so other web pages and other people on the network must not reach it.

- Listens on 127.0.0.1 only. Checks the Host header (DNS rebinding), and Origin on everything that changes something. The page gets a session cookie from a one-time link printed at start; `/v1` needs an app key.
- Keys are encrypted at rest with a key in a 0600 file, never sent to the page again, never logged.
- Git repositories, model output, web pages and issue text are untrusted. Arguments are passed as arrays, never through a shell, except where a command is the point (checks, an agent's shell), and there it goes through `sandbox`.
- Text from models is shown as text or sanitized markdown. No raw HTML, no remote images.

## Shape

```
src/shared     types and zod schemas both sides use
src/server     Hono on Node, node:sqlite, no build step in development
  dispatch.ts  the one door: every model call, from chat, /v1 or an agent, goes through it
  providers/   one adapter per protocol: anthropic (official SDK), openai (fetch, also Gemini, OpenRouter, Ollama, llama.cpp)
  router/      pure: facts in, a ranked choice with reasons out
  quota/       ledger, windows, forecast, modes
  engines/     follow, build, try, promote, run
  gateway/     /v1 in OpenAI's and Anthropic's shape
  board/       projects, tasks, claims, landing
  agents/      the hub's own loop, tools, sandbox, Claude Code, Codex
  memory/      the bridge to Crosstie
  views/       pages a model writes from the memory
src/web        React, shadcn/ui on its React Aria base, Tailwind
```

A model call: `dispatch(request)` → work out the kind → `router` ranks → quota is reserved → adapter streams → fall back if it fails before any text → ledger row → events to the page.

## Look

A quiet, dense work tool built from shadcn/ui: grey for everything that is there, color only for what runs, waits or broke. The rules are in [look.md](look.md). The components use shadcn's React Aria base, which brings the keyboard, screen readers and drag and drop.
