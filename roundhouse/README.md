# Roundhouse

One place for every language model you use: local ones, cloud ones, and the plans you already pay for. It runs on your computer, keeps its data in one folder, and has no account and no telemetry.

- **Chat** with the model that fits the question, or with one you choose. Each answer says which model it was, why, and what it cost.
- **Models** from Anthropic, OpenAI, Google Gemini, OpenRouter and any address that speaks OpenAI's protocol. Ollama, LM Studio, vLLM and llama.cpp are found by themselves when they run on this computer.
- **Engines** that local models run on, such as llama.cpp or a fork of it. Each is followed in its git repository, built or downloaded here, tried on your model, and rolled back if it is worse. You choose which engine runs which model. [What was run for real](docs/local-models.md).
- **Board** of tasks for each project. Agents take them, each in its own copy of the code, and nothing lands until your checks pass and, unless you turn that off, you have looked at it. The hub's own agent works with any model that can use tools; Claude Code and Codex work with the plans you have.
- **Memory** of each project: what agents and you learned, tied to the code it is about, by [Crosstie](../crosstie). When that code changes, a piece asks to be checked.
- **Routing** that says why it picked a model, and that you can correct.
- **Usage** of every request, with limits that warn or stop, and modes that pace what is left.
- **Notices** when a task needs you, agents run out of work, or a limit is used up: on your desktop, or sent to your phone (ntfy) or a chat (Slack, Mattermost, Discord).

How the parts fit together is in [docs/spec.md](docs/spec.md).

## Start

You need [Node](https://nodejs.org) 22.18 or later. From the root of this repository:

```sh
corepack enable
pnpm install
pnpm start
```

It opens your browser with a link that signs that browser in, once, and prints the same link. The first page shows which model servers and keys it found here. A key in your environment is only used after you say so.

| Variable          | What it does                          | Without it      |
| ----------------- | ------------------------------------- | --------------- |
| `PORT`            | Where it listens, always on 127.0.0.1 | `4100`          |
| `ROUNDHOUSE_HOME` | The folder for everything it keeps    | `~/.roundhouse` |
| `ROUNDHOUSE_OPEN` | `0`: doesn't open the browser         | opens it        |

Started a second time, it gives you a new link to the one that is running. If another program has the port, it says which, and offers the next free one.

## Where your data is

In `~/.roundhouse`:

- `roundhouse.db`: conversations, settings, the history of requests. SQLite.
- `master.key`: opens the API keys stored in the database. Keep it private. Without it, stored keys can't be read, also not from a backup.
- `backups/`: copies you made under Settings, Data. Restoring one happens at the next start, and keeps what was there before as another backup.

Settings, Data also exports everything as JSON, without keys. To remove Roundhouse, delete the folder.

## How safe it is

- It listens on 127.0.0.1 only, refuses requests that come from other websites, and every browser has to be signed in with a link from the terminal. Other programs that run as you on this computer can read its folder, like any of your files.
- API keys are encrypted in the database and never sent to the page again.
- What you send to a cloud model goes to that provider, under its terms. Local models get your messages on this computer.
- Before a request goes to a cloud model, keys and passwords in it are replaced by markers, and put back in the answer. They are found by their shape: API keys and tokens of common services, private keys, passwords in addresses, and `.env` lines. **A secret without a known shape is not found**, and pictures are not searched. Settings, General turns this down to a warning, or off, for everything or for one project.
- Notices leave this computer only after you give an address under Settings, Notices. They hold the project's name, the task's title and what it needs. The address is encrypted like a key.
- Without a cloud model turned on, it still fetches a public list of models and prices from openrouter.ai once a day. Nothing about you is in that request.

## What it doesn't do

No accounts or teams, no sync between computers, no plugins, no pictures or voice, no fine-tuning, and no hosted version. It isn't made to be reached from other computers.

## Work on it

```sh
pnpm dev      # the page at http://127.0.0.1:4100, reloading as you edit
pnpm check    # formatting, types, tests and a build
pnpm e2e      # the pages in a real browser
LAB=~/lab pnpm --filter roundhouse test   # also tests that run a real llama-server
```

[AGENTS.md](../AGENTS.md) has the rules for the code, and [docs/look.md](docs/look.md) those for the pages. [docs/security.md](docs/security.md) says what was tried against the hub, and what isn't covered.
