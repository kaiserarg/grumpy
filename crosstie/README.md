# Crosstie

The one place that says what is true for a project. Chats and agents that decide about the product write there, agents that code read it, and you can see all of it on a map. [How it works](docs/design.md), and [what following the code gains and costs](docs/bench.md).

It works by itself, and [Roundhouse](../roundhouse) uses it.

## Start

You need Node 22.18 and, for what is about code, git 2.36, or newer. In this repository, run `pnpm install`, then put the command on your PATH:

```sh
mkdir -p ~/.local/bin && ln -s "$PWD/crosstie/src/cli.ts" ~/.local/bin/crosstie
```

## Decide, and ask

```sh
crosstie decide pricing.trial "The trial lasts 14 days." --value 14 \
  --why "Most teams weren't set up after a week." --against "30 days: nobody starts before the last week"
crosstie ask pricing.trial   # the answer, why, what was turned down, and what is still open
crosstie ask pricing         # everything about pricing
crosstie ask                 # everything
crosstie map                 # the same, in a browser
```

A subject has one answer at a time. Whoever wants to change it has to name the answer they replace, so nobody overturns a decision they haven't read. What rested on the old answer is listed, in other decisions and in code, and marked until someone has looked at it.

## Projects

Everything is in one database on your machine, `~/.crosstie/crosstie.db`. `CROSSTIE_HOME` puts it in another folder. A repository starts as a project of its own, and all its clones and worktrees share that. To put several in one project, go to each and run `crosstie join NAME`. Without a repository, add `--project NAME` to any command. `crosstie projects` lists them.

## Two kinds of agents

|                    | Product: `crosstie mcp --as product` | Coding: `crosstie mcp`                           |
| ------------------ | ------------------------------------ | ------------------------------------------------ |
| Mostly             | Writes and reads                     | Reads                                            |
| Decisions          | `decide`, and change them            | `ask` for them. `question` one that doesn't work |
| Writes down        | Findings, rules, ideas that failed   | What the code is like, tied to the code          |
| Needs a repository | No, with `--project NAME`            | Yes                                              |

```sh
crosstie init          # shows what Claude Code, Codex and Cursor need for coding
crosstie init --write  # adds it: an MCP server, and a few lines in AGENTS.md
claude mcp add product -- crosstie mcp --as product --project NAME   # an agent that decides
```

Name one to get only that: `crosstie init claude --write`. Codex reads a project's `.codex/config.toml` only if you trust that project. The role is what an agent is started with. It keeps honest agents to their part. It doesn't stop a program on your machine that wants to get around it.

## On your computer, or in the cloud

|                                  | On your computer  | In the cloud                        |
| -------------------------------- | ----------------- | ----------------------------------- |
| Costs                            | Nothing           | Paid by the month                   |
| Claude Code, Codex, Cursor       | Yes               | Yes                                 |
| Claude, ChatGPT on web and phone | **No**            | Yes, where they allow such services |
| Several computers                | By hand, as files | In step by themselves               |
| Who has it                       | Only you          | You, and whoever runs the cloud     |

You start on your computer, and there is nothing to set up. A chat on the web can't reach your computer, so for those you need the cloud. **No cloud is open to anyone yet.** The service is in [cloud](cloud), and tells whoever runs it how to put it online.

With one online, open its address, continue with Google and pay. Then add `https://ITS-ADDRESS/mcp` to Claude or ChatGPT as a custom connector. You need no command for that. To bring a computer along, press "Connect a computer" there, and:

```sh
crosstie cloud https://ITS-ADDRESS   # asks for the code on that page, once for each computer
crosstie share                       # this project is there too, from now on
crosstie share NAME                  # on another computer, or for a project that a chat began
```

A shared project stays in step with every command, and before an agent reads. Without a connection you can still read, with a word that it may be out of date, and write notes, which are sent later. To decide you need the connection, because a subject has one answer for everybody. What you don't share never goes to the cloud.

**Going back.** A computer that shares a project has all of it. `crosstie unshare` keeps it there and stops sharing. Without such a computer, press "Download" on your page, and then `crosstie import FILE --project NAME`. Then delete what is in the cloud, on the same page. If you stop paying, you can still read and download everything, but nothing new is kept there.

## Pages

Ask a chat to write something up from the memory and keep it: "Write a page about our pricing for a new investor, and save it." Every statement on it names the fact it comes from, and one that names none is marked. When a fact changes, the page says which statement is out of date. To correct a page, correct the fact, and have the page written again.

Pages are for people. Agents are never given one as a fact, so a page can't become a second truth. They are beside the map, in `crosstie map` and in the cloud. `crosstie pages` lists them too.

## Notes about code

```sh
crosstie remember "The port is fixed, because the proxy in front only knows this one" \
  --kind decision --tie src/server.ts#port
crosstie recall port
```

`src/server.ts#port` is the function or constant `port` in that file. A tie can also be a file (`src/server.ts`) or lines of it (`src/server.ts:10-20`). Type paths as you would for git, from the folder you are in. With `--from ID`, a note rests on a decision, and hears of it when that changes.

Now change that function, and ask what your change touches:

```sh
crosstie check
```

It lists the piece and exits with 1. After you commit, `crosstie log --state check` still has it. If it is still true, `crosstie confirm ID`. If not, `crosstie refute ID "why"`. Switch to a branch where the code didn't change, and the piece holds there without a word from you.

## Good to know

- `crosstie export > FILE` writes a project out, and `crosstie import FILE` adds it to a project on another machine. Doing it again adds only what is new. Notes about code find their repository again if both were cloned from the same place.
- What came from a web page or an issue is marked `from outside`.
- A piece may carry a proof, a shell command. `crosstie prove` shows each one and asks first. `--yes` answers only for proofs that were typed on your machine or that you agreed to before. A proof that a model wrote is always asked about.
- Withdrawing a piece stops it from being used. It stays in the database, so don't put secrets in it.

If you used Crosstie when it kept its log in git, on `refs/crosstie/log`: that is read into the database by itself, and nothing is written there any more.

## When git is not simple

What was learned on a commit stays with the work when that is rebased, picked, amended or squashed, and goes when it is reverted. [The rules](docs/design.md#the-idea) say how that is recognised. Two cases to know:

- A squash that was changed while merging can't be recognised. Pieces without a tie, learned on that branch, are then `elsewhere`. Tied pieces hold where their code is. `crosstie landed BRANCH` says that the last commit is that branch, and brings the others along.
- In a shallow clone, git doesn't know the older commits. Pieces without a tie from there are in `check`. `git fetch --unshallow` answers it.

A partial clone works too, also without its remote. What needs a file that isn't there yet is doubted, not guessed.

## In a hook

```sh
# .git/hooks/pre-commit
exec crosstie check
```

`crosstie --help` lists every command. All of them take `--json`.
