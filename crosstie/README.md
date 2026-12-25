# Crosstie

Project memory for coding agents that follows the code: small pieces of knowledge, tied to the code they describe and to each other. Git decides which of them hold on the commit you are on, so nothing has to be kept up to date by hand. [How it works](docs/design.md), and [what it gains and costs](docs/bench.md).

It works by itself, and [Roundhouse](../roundhouse) uses it.

## Start

You need git 2.36 and Node 22.18, or newer. In this repository, run `pnpm install`, then put the command on your PATH:

```sh
mkdir -p ~/.local/bin && ln -s "$PWD/crosstie/src/cli.ts" ~/.local/bin/crosstie
```

In a project of yours:

```sh
crosstie remember "The port is fixed, because the proxy in front only knows this one" \
  --kind decision --tie src/server.ts#port
crosstie recall port
```

`src/server.ts#port` is the function or constant `port` in that file. A tie can also be a file (`src/server.ts`) or lines of it (`src/server.ts:10-20`). Type paths as you would for git, from the folder you are in.

Now change that function, and ask what your change touches:

```sh
crosstie check
```

It lists the piece and exits with 1. After you commit, `crosstie log --state check` still has it. If it is still true, `crosstie confirm ID`. If not, `crosstie refute ID "why"`. Switch to a branch where the code didn't change, and the piece holds there without a word from you.

## With Claude Code, Codex and Cursor

```sh
crosstie init          # shows what each of them needs
crosstie init --write  # adds it: an MCP server, and three lines in AGENTS.md
```

Name one to get only that: `crosstie init claude --write`. They get six tools: `recall`, `since`, `remember`, `confirm`, `refute` and `show`. Codex reads a project's `.codex/config.toml` only if you trust that project.

## With others

The memory is in git, on the ref `refs/crosstie/log`. A normal push doesn't send it, `crosstie sync` does, both ways. Whoever can push to the remote can write to the memory you get back, so read it as you would read their code:

- What came from a web page or an issue is marked `from outside`.
- A piece may carry a proof, a shell command. `crosstie prove` shows each one and asks first. `--yes` answers only for proofs that were typed on your machine or that you agreed to before. A proof that a model wrote is always asked about.
- Withdrawing a piece stops it from being used. It stays in git's history, so don't put secrets in it.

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
