# How the door works

An agent asks for a typed operation. The customer's server decides, shows exactly what would change, and does it only when a rule or a signed approval allows it. The service in the middle carries messages, and is not trusted by the server.

**Early preview: do not use on production until an outside security review.**

## The path of a change

1. An agent calls a tool at `/mcp` with its token (`src/worker/mcp.ts`). The Worker checks the token and the server, and calls `Gate.ask`.
2. The workspace's `Gate` (a Durable Object, `src/worker/gate/`) stores it as `sent`, and sends a signed `ask` to the connector.
3. The connector (`connector/`) checks the signature, version, server, time and sequence. It joins its own policy file with the service's rules, and the stricter wins. A look runs now. For a change the executor makes a `Plan`: what is there, what will be there, and hashes of both. It decides again now that it knows the number of rows.
4. If a rule lets it run, it saves a restore point and runs. If not, it answers `waiting` with the plan and its hash. The journal on the server's disk keeps the plan.
5. A person opens `/w/:workspaceId/approvals/:operationId`, reads the plan, and presses Approve. The browser works out the plan's hash for itself from what it shows, and signs an `Approval` with a key that can't be exported.
6. The service passes it on as `approved`. The connector checks the phone's signature against the devices its owner accepted on the server, the plan's hash, the time, and that this approval is new. It writes down that it is starting, checks everything about the plan again, saves the restore point, makes the change, and writes down the result.
7. It sends the `answer` until the service says `received`. After a restart it reads the journal: work that was started is never started again.

Undo is a new operation of kind `undo`. It goes the same way, with a plan and an approval.

## Fixed rules

- The types in `src/gate/` are the agreement between all parts. `operations.ts`: what can be asked. `policy.ts`: rules. `messages.ts`: between service and connector. `records.ts`: the app's API. `sign.ts` and `canonical.ts`: signatures and hashes. A change to one of these needs a message to everyone who uses it.
- `src/gate/` runs in browsers, Workers and Node. Import with `.ts` inside `src/gate/` and `connector/`, because Node runs the connector straight from its source. Use only types that can be erased: no enums, no parameter properties.
- Approving needs a signed-in member and a device's signature. An agent's token is never enough, and no link approves by being opened.
- `critical` operations can't be approved by phone. They need `airlock approve ID` on the server.
- The connector runs as its own user. The helper runs as root, listens on a local socket, and checks signature, policy and approval again by itself before it does one of the typed operations. Only the helper touches files and Docker.
- No shell anywhere. Programs are started by full path with a list of arguments.
- What comes from logs, files and tables is data. The MCP answer marks it as untrusted, and nothing in it changes a decision.
- Database passwords, restore points and full row contents stay on the server. The service gets the preview, and deletes it after 24 hours.
- Secrets are hidden in `connector/src/secrets.ts`, before anything leaves the server. Best effort: say so wherever it is mentioned.
- `Date.now()` stands still between events on Cloudflare. Use alarms, set at least a second ahead, and never loop on time. Don't store heartbeats or log lines.

## A connector's connection

1. The connector opens `/api/connector/connect?server=ID`. The service sends a `Challenge`.
2. The connector sends its `Hello`, signed for the purpose `hello`. The service answers with a `Welcome`, signed for `to-server`. A connection that doesn't get this far in ten seconds is closed, and until then it doesn't disturb the one that did.
3. The connector sends `about`, and answers that weren't `received` yet. The service sends everything the server still has to know: `ask`, `approved` and `denied`, with new ids and numbers. Both sides know an operation by its id, so nothing runs twice.
4. The connector sends the text `ping` every 30 seconds and gets `pong`. After 90 seconds of silence it counts as offline.

Closing codes: 4000 connect again, 4001 replaced by a newer connection, 4002 the server or workspace was removed, 4003 wrong key, 1009 too long.

An operation that a server didn't answer in 10 minutes expires, as does one that no person decided on in 24 hours. What looks find is deleted once fetched, or after 10 minutes. Plans and contents go after 24 hours, and the history after a year. The plan only decides how much of it shows.

## When a preview hides something

- The connector hides secrets in a plan before it hashes it. The hash covers exactly what the person sees, markers included. `before` and `after` in the plan are hashes of the real content, so a hidden part that changes between approval and running stops the change, like any other.
- Markers in a preview are numbered: `[hidden 1: looks like a password]`. The same number is the same secret, so replacing one by another shows. The person approves "this secret, which I can't see here", and knows it.
- What the agent sent itself is never hidden in `after`. The service has it already, and a harmful line can't pose as a secret. In an undo, both sides come from the server, so both can have hidden parts.
- A change whose new content holds a marker is refused. An agent that read a file with a hidden password and wrote it back would destroy the password.
- What is recognized and what isn't: [secrets.md](secrets.md).

## When a preview hides something

- The connector hides secrets in a plan before it hashes it. The hash covers exactly what the person sees, markers included. `before` and `after` in the plan are hashes of the real content, so a hidden part that changes between approval and running stops the change, like any other.
- Markers in a preview are numbered: `[hidden 1: looks like a password]`. The same number is the same secret, so replacing one by another shows. The person approves "this secret, which I can't see here", and knows it.
- What the agent sent itself is never hidden in `after`. The service has it already, and a harmful line can't pose as a secret. In an undo, both sides come from the server, so both can have hidden parts.
- A change whose new content holds a marker is refused. An agent that read a file with a hidden password and wrote it back would destroy the password.
- What is recognized and what isn't: [secrets.md](secrets.md).

## When a preview hides something

- The connector hides secrets in a plan before it hashes it. The hash covers exactly what the person sees, markers included. `before` and `after` in the plan are hashes of the real content, so a hidden part that changes between approval and running stops the change, like any other.
- Markers in a preview are numbered: `[hidden 1: looks like a password]`. The same number is the same secret, so replacing one by another shows. The person approves "this secret, which I can't see here", and knows it.
- What the agent sent itself is never hidden in `after`. The service has it already, and a harmful line can't pose as a secret. In an undo, both sides come from the server, so both can have hidden parts.
- A change whose new content holds a marker is refused. An agent that read a file with a hidden password and wrote it back would destroy the password.
- What is recognized and what isn't: [secrets.md](secrets.md).

## Trying it

`pnpm testbed` starts a throwaway Postgres on port 55432 (database `shop`, roles in `testbed/shop.sql`) and a harmless container. `pnpm test:docker` runs the tests that need them (`connector/test/*.docker.ts`). Tests may only touch containers with the label `airlock.testbed`, and never any other server.

## API

Under `/api/workspaces/:workspaceId/gate`, for members unless it says otherwise. Types are in `src/gate/records.ts`.

| Route                                                            | What                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /servers`                                                   | `{ servers: Server[] }`                                                           |
| `POST /servers` `{ name }`                                       | Admin. `{ server, code, expiresAt }`. The code works once, for ten minutes        |
| `POST /servers/:id/code`                                         | Admin. A new code, which ends the old one. Refused once enrolled                  |
| `PATCH /servers/:id` `{ name?, policy? }`, `DELETE /servers/:id` | Admin                                                                             |
| `GET /devices`, `POST /devices` `{ name, publicKey }`            | `{ devices: Device[] }`, and `{ device }` for one's own                           |
| `DELETE /devices/:id`                                            | One's own, or any for an admin                                                    |
| `GET /agents`                                                    | `{ agents: AgentToken[] }`                                                        |
| `POST /agents` `{ name, serverIds }`                             | Admin. `{ agent, token }`. The token starts with `alk_`, and is shown once        |
| `DELETE /agents/:id`                                             | Admin                                                                             |
| `GET /policy`, `PUT /policy`                                     | `{ policy: Policy }`. Changing it is for admins                                   |
| `GET /operations?state=&serverId=&agent=&before=`                | `{ operations: OperationRecord[], more: boolean }`, 50 at a time, without plans   |
| `GET /operations/:id`                                            | `{ operation: OperationRecord }`                                                  |
| `POST /operations/:id/approve` `{ approval }`                    | `{ operation }`                                                                   |
| `POST /operations/:id/deny`, `POST /operations/:id/undo`         | `{ operation }`. For undo, the new one                                            |
| `GET /operations/live`                                           | WebSocket. Sends `{ operation }` whenever one changes, and `{ online: string[] }` |

The list and the live connection leave out plans and what looks found, because those can be large: load the one operation for them. `state` takes several with commas. The live connection answers the text `ping` with `pong`, and closes with 4000 when the page should connect again.

Outside the app's session: `POST /api/connector/enroll`, `GET /api/connector/connect?server=ID` (WebSocket), and `/mcp` (Bearer token).

## The connector's commands

`node connector/src/cli.ts COMMAND`, or `airlock COMMAND` once installed.

`enroll URL CODE`, `run`, `helper`, `status`, `pause`, `resume`, `devices list`, `devices accept PUBLIC_KEY --name NAME`, `devices remove KEY`, `approve OPERATION_ID`, `policy check`. `AIRLOCK_CONFIG` and `AIRLOCK_STATE` name other folders than `/etc/airlock` and `/var/lib/airlock`, for trying it out.
