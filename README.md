# Workspace

| Folder                       | What it is                                                                                                                          | State         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| [roundhouse](roundhouse)     | One place for every language model you use, local and cloud, with routing, quotas, an engine shed and a board that agents work from | First version |
| [crosstie](crosstie)         | Project memory that follows the code, used by Roundhouse and usable without it                                                      | First version |
| [claudeagensh](claudeagensh) | Runs a team of Claude Code agents on one repository. It builds the two above                                                        | In use        |
| [airlock](airlock)           | A safe door between AI coding agents and production servers                                                                         | On hold       |
| [party-game](party-game)     | A browser party game                                                                                                                | On hold       |

```sh
corepack enable   # Node 22.18 or later
pnpm install
pnpm start        # opens Roundhouse at http://127.0.0.1:4100
```
