# How agents connect

Agents speak the Model Context Protocol over HTTP at `/mcp`. The code is `src/worker/mcp.ts` (requests), `src/worker/mcp/protocol.ts` (the protocol's rules), `tools.ts` (what can be asked) and `answers.ts` (what the agent reads).

## Signing in

An admin makes a token under Settings, Agents. It starts with `alk_`, is shown once, and only its hash is kept. It works for all servers or for chosen ones, and stops at its next request once it is revoked, or once the person who made it leaves or is no longer an admin. What it still had waiting ends with it. A token never works on the app's own API: that answers 403 and writes it in the activity log.

One token can make 120 requests a minute. Web pages can't connect: a request with an `Origin` header gets 403. There is no OAuth yet.

## Versions of the protocol

- `2026-07-28`: every request carries its version, and the headers `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` must match the body.
- `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`: the client starts with `initialize`. It gets no session id, because there is no session. Batches of messages are refused.

Every answer is plain JSON. There are no streams.

## Tools

`list_servers`, `check_operation`, and one for each kind in `src/gate/operations.ts`, named with `_` in place of the dot: `database_update`. A new kind there needs a line in `ABOUT` in `tools.ts`, which the type checker asks for. Undo and approve are never tools.

A call waits up to 20 seconds for the server. `check_operation` also waits for the person. An agent sees only what its own token asked for.

## What an agent is told

- The text of a waiting change has its id, its link, and one line about it. The rows and file contents in the plan are left out, because the rules may not let this agent read them.
- What comes from a server stands between two lines with a random mark, new for each answer. That helps a model tell data from instructions. It is not what keeps the server safe: that is the rules on the server, and approvals signed on a phone.
- Output of a look is handed over once and then deleted.
