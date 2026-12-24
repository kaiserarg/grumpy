#!/bin/sh
# `pnpm try`: the app, a throwaway database, a connector, an account and an agent's token, all on this
# machine. PORT chooses the app's port. Ctrl+C stops and deletes everything.
set -eu
cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
	echo "Docker isn't running. It is needed for the throwaway database." >&2
	exit 1
fi
[ -d node_modules ] || pnpm install

exec node --disable-warning=ExperimentalWarning test/path/try.ts
