# Crosstie

Project memory for coding agents that follows the code: small pieces of knowledge, tied to the code they describe and to each other. Git decides which of them hold on the commit you are on, so nothing has to be kept up to date by hand. [How it works](docs/design.md), and [what it gains and costs](docs/bench.md).

It works by itself, and [Roundhouse](../roundhouse) uses it.

## Start

You need git 2.36 and Node 22.18, or newer. In this repository, run `pnpm install`, then put the command on your PATH:

```sh
ln -s "$PWD/crosstie/src/cli.ts" ~/.local/bin/crosstie
```

In a project of yours:

```sh
crosstie remember "The port is fixed, because the proxy in front only knows this one" \
  --kind decision --tie src/server.ts#port
crosstie recall port
```

Now change that function, and ask what your change touches:

```sh
crosstie check
```

It lists the piece and exits with 1. If it is still true, `crosstie confirm ID`. If not, `crosstie refute ID "why"`. Switch to a branch where the code didn't change, and the piece holds there without a word from you.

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

## In a hook

```sh
# .git/hooks/pre-commit
exec crosstie check
```

`crosstie --help` lists every command. All of them take `--json`.
