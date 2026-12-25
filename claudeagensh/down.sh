#!/usr/bin/env bash
# Stops the team's services. What they stored stays in TEAM_HOME (~/swarm), so up.sh picks it up again.
set -euo pipefail
export TEAM_HOME="${TEAM_HOME:-$HOME/swarm}"
set -a
. "$TEAM_HOME/secrets.env"
set +a
if [ -f "$TEAM_HOME/board.pid" ]; then
	kill "$(cat "$TEAM_HOME/board.pid")" 2> /dev/null || true
	rm "$TEAM_HOME/board.pid"
fi
AGENSH="$TEAM_HOME/agensh" docker compose -p claudeagensh -f "$(dirname "$0")/stack.yml" down
