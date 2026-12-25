# Security

Who might try what against the hub, what stops it, and what we live with. "Test" names the file that tries it: in `test/server`, or in `test/browser` for `.spec.ts`. Last gone through on 2026-12-25: the page, `/api`, `/v1` and `/mcp`. Agents, checks, repositories and engines have a section of their own at the end.

## Who we think of

- A web page you visit, which can send requests to 127.0.0.1.
- Another user of this computer.
- A program you gave an app key.
- Text that a stranger wrote: a repository, a web page, a model's answer, a provider's error.

A program that runs as you can read the hub's files, its master key too. The hub can't defend against that.

## Tried, and held

| Tried                                                                                      | What stops it                                                                    | Test                         |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------- |
| Another site's page, `Origin: null`, another port of this machine                          | Origin has to be our own                                                         | attacks, guard               |
| A name that points to 127.0.0.1 (DNS rebinding), look-alike names                          | Host has to be 127.0.0.1, localhost or [::1]                                     | attacks, guard               |
| An absolute request address, two Host headers                                              | 421                                                                              | by hand                      |
| `/%61pi`, `/x/../api`, `/api%2F`, `//api`, `/../` for a file                               | Sign-in is asked, or only the page's own HTML comes back                         | by hand                      |
| The sign-in link a second time, a guessed cookie                                           | Works once; only hashes are kept                                                 | guard                        |
| The page's cookie at `/v1` and `/mcp`, no key, a wrong key                                 | They only take an app key                                                        | mcp, gateway                 |
| An app kept to this machine asking for a cloud model                                       | Refused by the router, not only by the list                                      | gateway                      |
| A provider's address with `file:`, a sign-in in it, or http across the internet with a key | Refused                                                                          | attacks                      |
| A provider that redirects                                                                  | Not followed, so key and text stay                                               | attacks                      |
| A provider that repeats the key in its errors                                              | Taken out before the page, the app, the ledger and the export                    | attacks                      |
| Script, frames, styles, `javascript:` and `data:` links in an answer or a title            | Shown as text; pictures become links; the page's policy allows no foreign script | attacks.spec.ts, chat-blocks |
| Instructions to a model in chat                                                            | Chat offers no tools, so an answer can only be read                              | by reading the code          |
| An app leaving a command to run, or starting work on the board                             | `/mcp` takes ideas and notes, never `proof`                                      | mcp                          |

## Tried, and fixed

Each has a test in `attacks.test.ts` that failed before.

- 300 kB of `KEY_KEY_…` in any text for a cloud model stopped the whole hub for two minutes, while it looked for secrets. A file in a repository was enough.
- A key in a tool's description or in the wanted format went to the cloud unhidden.
- With the hub on Local only, an app that asked for `auto:best` reached the cloud.
- In a `ROUNDHOUSE_HOME` that others may open, they could read the database.
- `/api` read bodies of any size into memory.
- A deeply nested request failed as if the model were at fault.
- A request passed on to OpenRouter could name more `models`, past the ones turned on here and their prices.
- An older backup brought removed app keys and old sign-ins back to life.
- A chat answer of thousands of nested quotes broke its conversation's page for good.
- 100 kB of `[[[…` as a first message stopped the hub for ten seconds, to find a title.
- A provider that never ended its line made the hub slow, and could fill its memory.
- The page's policy left out `base-uri`, `form-action` and `object-src`.

## Accepted

- **Cookies don't know ports.** A server on another port of 127.0.0.1 that you open in the same browser gets the hub's cookie, and could use it. Open strangers' pages under `localhost` or in another browser profile.
- **A local server is trusted by its port.** Whatever answers like a model server on 11434, 1234, 8000 or 8080 is added as local, and may be sent private text. On a computer you share, look at the Models page.
- **An app with "projects" on writes memory** that agents later read, under the app's name. It can mislead them. Give it only to programs you trust.
- **An app's limit counts what was used**, so one request can go over it. A model without a known price doesn't count in dollars.
- **Secrets are found by their shape.** A password in a sentence goes through. Pictures and files aren't searched.
- **A link in an answer can carry what the conversation says** to its site, when you press it.
- **The hub sets only its own files' permissions.** A `ROUNDHOUSE_HOME` you made yourself keeps the folder's: agents' copies of your code are in there.

## Agents, checks, repositories and engines

What a hostile repository, model or download could try, last gone through on 2026-12-25. Tried on Linux with git 2.43, bubblewrap 0.9.0 and Claude Code 2.1.358. The macOS sandbox and Codex were only read, not run. The git on that machine was wrapped so that it doesn't start programs a repository names, so the tests follow git's own trace of where it goes; that a planted program really ran was not seen. "Test" names the file in `test/server` that tries it.

### Tried, and fixed

| What could happen                                                                                                                                                                                                                                                                                               | Now                                                                                                                                                                                    | Test                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `claude -p` asks nobody whether to trust a folder. Seen: a hook in a repository's `.claude/settings.json` and a server in its `.mcp.json` ran at the start of a task, outside the sandbox. An earlier agent could have written them                                                                             | Claude Code starts with your own settings only. The project's hooks, tool servers, skills and permission rules are left out, and its AGENTS.md or CLAUDE.md is put in the task instead | programs                        |
| Codex reads a project's `.codex` folder when you trust the project, and its worktrees count as that project                                                                                                                                                                                                     | The worktree is named as untrusted for the run. From Codex's source, not tried                                                                                                         | programs                        |
| An agent fills a submodule's empty folder with a repository of its own. Git goes in there with the settings it finds, which can name a program, and the hub's git isn't in the sandbox. `.gitmodules` can ask for it. Seen: git went in from `add`, from the stash inside `merge`, and from Crosstie's `status` | None of them goes in, and a landing empties those folders first                                                                                                                        | hostile, and Crosstie's hostile |
| Typing a folder's path under "Add a project" compared its files, which runs the filters in its `.git/config`                                                                                                                                                                                                    | Looking runs nothing. A repository whose own settings start programs shows them, and is added only after a yes                                                                         | hostile                         |
| Crosstie ran git with a repository's hooks and fsmonitor                                                                                                                                                                                                                                                        | Off, as in the hub's own git                                                                                                                                                           | Crosstie's hostile              |
| A command that leaves its process group (`setsid`) lived on after a stop where there is no bubblewrap, and one started by a coding tool held up its run for good                                                                                                                                                | Found by a mark in its environment, and ended                                                                                                                                          | hostile                         |
| Tokens in the config of a submodule or a worktree could be read inside the sandbox                                                                                                                                                                                                                              | Hidden like those in the main config                                                                                                                                                   | hostile                         |
| `crosstie prove --yes` ran commands that a model had left through MCP                                                                                                                                                                                                                                           | Those are shown and asked about, like ones from elsewhere                                                                                                                              | Crosstie's cli                  |

### Tried, and held

| What                                                                                                         | What stops it                                                                     | Test                    |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------- |
| A command in the sandbox reading `~/.ssh`, the hub's key or its environment, or writing outside its worktree | Home folders and the hub's folder aren't there; the environment starts empty      | sandbox                 |
| A link out of the worktree, `..` or `.git` in a file tool; AGENTS.md as a link to a private file             | Real paths are compared                                                           | agent, programs         |
| `ext::`, `file:` and ssh addresses, sign-ins in addresses, and names with a dash in front for engines        | Only `https://` and a short list of characters                                    | engines                 |
| A release or model file that was changed                                                                     | SHA-256 from GitHub or Hugging Face, compared before it is unpacked or named      | engines, files          |
| An engine that asks for its key on some addresses only (vLLM)                                                | A socket file in a private folder, behind a gate that asks for the key everywhere | catalogue               |
| A Strata configuration that names a program of its own                                                       | Only `component:strata-…` is taken                                                | catalogue               |
| A release file with a name that leads elsewhere, or a fork of an engine whose package has a fixed name       | The whole name has to match, and the fork is refused                              | catalogue               |
| Forged or broken lines in a memory log from git or a file, and paths in it that lead out                     | Each line is checked; links aren't followed                                       | Crosstie's ledger, ties |
| Proofs from memory                                                                                           | The hub never runs one. Only `crosstie prove` does                                | by reading the code     |

### Accepted

- **An engine is a program you chose to run.** Its build, its releases and its server run with your rights, outside the sandbox. Adding one asks. With "build by itself" on, whoever can push to that repository can run code here.
- **vLLM, Basalt and Strata fetch more than the hub checks.** The hub compares the checksum of the release itself. The Python packages that vLLM asks for come from PyPI and PyTorch without a list of checksums; Basalt's are held to its `uv.lock`; Strata downloads its own engine and checks its own signature.
- **The checksum of a release comes from the same place as the file.** It finds damage and a swapped download, not a project that was taken over.
- **Without a sandbox, setup and checks run agents' code with your rights**, and nobody is asked. The pages say so. Install bubblewrap.
- **Claude Code works outside the hub's sandbox**, by your own rules. It may edit files and run the project's checks unasked, and those run what it edited.
- **With the network on for a project**, its commands reach everything this machine reaches, also other programs on 127.0.0.1. Setup always has the network.
- **The rest of the disk can be read in the sandbox**: `/etc`, `/opt`, `/srv` and other places outside home folders. Nothing limits memory, disk or processors.
- **Agents of one project share a package cache.** One can spoil it for the project's next setup and checks, not for other projects or for you.
- **A child that leaves its group and also wipes its environment** gets away where there is no bubblewrap.
- **Programs in a project's git settings are asked about once**, when it is added. Projects added before this, and settings that change later, aren't looked at again.
- **Who may push to a repository may write to its memory**, and can claim to be a person. Agents get it as information, but it can mislead them.
- **What landed is code.** Your editor or shell may run files from it, such as `.vscode` or `.envrc`. Look at the diff.
