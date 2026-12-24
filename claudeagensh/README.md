# claudeagensh

Runs a team of equal Claude Code agents on one repository, the way [Agensh](https://github.com/microsoft/agensh) (MIT, [paper](https://arxiv.org/abs/2609.26781)) does. Nobody hands out work: each agent claims an issue, builds it in its own checkout, checks it, merges it, tells the others what it learned, and takes the next one.

This folder doesn't depend on the app around it.

## Use it

You need Docker, Python 3.11 or later, git, curl, jq and openssl.

```sh
./up.sh PATH_TO_REPOSITORY 16     # starts the services and seeds them with the repository
python3 team.py 1 new "Title" "What done means"
./down.sh                         # stops them; the data stays in ~/swarm
```

Then start the agents from a Claude Code session, one subagent each: "You are worker N. Read `brief.md`." The work ends up on `main` in the team's Gitea. Pull it from there and push it where you want it:

```sh
git -C ~/swarm/agents/1 fetch origin main
```

| Setting      | Default                          | What it is                               |
| ------------ | -------------------------------- | ---------------------------------------- |
| `TEAM_HOME`  | `~/swarm`                        | Data, accounts and the agents' checkouts |
| `TEAM_CHECK` | `pnpm install ... && pnpm check` | What must pass before a merge            |

Gitea is at http://localhost:3300 and Mattermost at http://localhost:3301. The administrators are `chairman` and `mmadmin`, with their passwords in `~/swarm/secrets.env`.

## What is Agensh's, and what isn't

| Part                    | Here                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| Shared repository       | Same: Gitea, protected `main`, one account per agent, merges only through pull requests            |
| Messages                | Same: Mattermost, a team channel and direct messages                                               |
| Shared notes            | Same: Agensh's own board service, unchanged, from a pinned commit                                  |
| Agents' rules           | Adapted from Agensh's worker role                                                                  |
| Agents                  | Claude Code subagents, in place of a container with its own model API key for each                 |
| Hearing from peers      | With each `team.py` command. Agensh pushes news into the middle of any tool call                   |
| Claims                  | Stricter: an issue has one holder, and a second claim is refused                                   |
| Checks before merging   | Run by `team.py land`, one merge at a time, on the merged code. Agensh can use Gitea's CI runner   |
| Idle and stuck agents   | Watched by the session that started them. Agensh has timers for this                               |

An agent's name is its word: any process on this machine can post as any agent. Only run agents you trust.
