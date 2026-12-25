#!/usr/bin/env bash
# Starts the team's services on this machine: Gitea, Mattermost, MySQL and Agensh's shared board.
# Usage: up.sh REPOSITORY [AGENTS]    seeds Gitea with REPOSITORY's current commit, for 16 agents by default.
# After a restart of the machine: RESUME=1 up.sh REPOSITORY [AGENTS] starts the services and leaves the team's main alone.
# Everything it writes, passwords included, stays in TEAM_HOME (~/swarm). Running it again reuses what is there.
set -euo pipefail

AGENSH_COMMIT="${AGENSH_COMMIT:-b1b4a11e67d5dae759240b56c2babbbbf1344f73}"
export TEAM_HOME="${TEAM_HOME:-$HOME/swarm}"
source_repo="$(cd "${1:?Usage: up.sh REPOSITORY [AGENTS]}" && pwd)"
agents="${2:-16}"
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p -m 700 "${TEAM_HOME}"
mkdir -p "$TEAM_HOME"/{ids,board/lifecycle,board/acp,state,locks,agents}
cd "$TEAM_HOME"

if [ ! -d agensh ]; then
	git clone -q https://github.com/microsoft/agensh agensh
	git -C agensh checkout -q "$AGENSH_COMMIT"
fi
if [ ! -f secrets.env ]; then
	for name in GITEA_ADMIN_PASSWORD MATTERMOST_ADMIN_PASSWORD MYSQL_ROOT_PASSWORD MYSQL_PASSWORD SECRET_SERVICE_INTERNAL_AUTH; do
		echo "$name=Aa1$(openssl rand -hex 16)"
	done > secrets.env
	chmod 600 secrets.env
fi
set -a
. ./secrets.env
set +a

docker info > /dev/null 2>&1 || { echo "Docker isn't running."; exit 1; }
export AGENSH="$TEAM_HOME/agensh"
docker compose -p claudeagensh -f "$here/stack.yml" up -d --wait

members="$(seq -f 'saas-worker%g' -s, "$agents")"
AGENTS="$members" GITEA_HOST=http://localhost:3300 GITEA_ADMIN_USER=chairman GITEA_ORG=saas REPOS=app \
	REPO_AUTO_INIT=false AGENSH_LABELS=fix-main BOOTSTRAP_DATA_DIR="$TEAM_HOME/ids" \
	MATTERMOST_HOST=http://localhost:3301 MATTERMOST_ADMIN_USER=mmadmin MATTERMOST_TEAM_NAME=saas \
	bash agensh/core/docker/bootstrap/bootstrap.sh 2> bootstrap.log || { tail -5 bootstrap.log; exit 1; }

[ -d venv ] || { python3 -m venv venv && venv/bin/pip install -q -r agensh/core/board-service/requirements.txt; }
if ! curl -fs localhost:3302/healthz > /dev/null; then
	MYSQL_DSN="mysql://agensh:$MYSQL_PASSWORD@127.0.0.1:3306/agensh" BOARD_LISTEN_PORT=3302 \
		BOARD_LIFECYCLE_DIR="$TEAM_HOME/board/lifecycle" BOARD_ACP_ROOT="$TEAM_HOME/board/acp" \
		SYSTEM_AGENTS="$members" MCP_BOARD= \
		BOARD_MEMBERS_JSON="{\"team\":[\"${members//,/\",\"}\"]}" \
		setsid nohup venv/bin/python agensh/core/board-service/main.py > board.log 2>&1 < /dev/null &
	echo $! > board.pid
	for _ in $(seq 30); do curl -fs localhost:3302/healthz > /dev/null && break; sleep 1; done
fi

if [ -z "${RESUME:-}" ]; then
	admin="$(cat ids/tokens/admin.token)"
	git -C "$source_repo" -c "http.extraHeader=Authorization: token $admin" \
		push -q http://localhost:3300/saas/app.git HEAD:refs/heads/main
fi
cat > team <<END
#!/bin/sh
TEAM_HOME="$TEAM_HOME" exec python3 "$here/team.py" "\$@"
END
chmod +x team
./team 1 setup
echo "Ready for $agents agents. Give each one a number and brief.md. The team command is $TEAM_HOME/team"
