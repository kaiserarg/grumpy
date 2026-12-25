# Crosstie: project memory that follows the code

Agents keep a project's context in documents: a CLAUDE.md, a plan, a progress file. Someone has to keep rewriting them, they go stale silently, and they say the same thing on every branch. Crosstie has no documents. It keeps small **pieces** of knowledge, tied to the code they describe and to each other, and works out from git which of them hold _right now, on this commit_.

## The idea

> What the project knows is a function of two things: an append-only log of pieces, and the commit you are standing on.

Nothing is ever edited to stay up to date. A piece's state is computed, never stored:

| State       | Meaning                                                       | How it is worked out                                                    |
| ----------- | ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `holds`     | Use it                                                        | Everything below is false                                               |
| `check`     | The code it describes has changed since it was last confirmed | A tied span's hash differs at this commit                               |
| `shaken`    | Something it rests on no longer holds                         | A `because` premise is not `holds`. Cascades, any depth                 |
| `replaced`  | A newer piece present on this commit took its place           | A `replaces` tie, or the same `slot`                                    |
| `refuted`   | Someone showed it is false                                    | A `refute` event present on this commit                                 |
| `undone`    | The commit that taught us this was reverted                   | Git's revert trailer, or an inverse patch                               |
| `elsewhere` | Learned on a branch that isn't part of this commit            | The birth commit isn't an ancestor, and the tied code isn't here either |
| `withdrawn` | Its author, or a whole run, was struck from the record        | A `withdraw` event. Not tied to a commit                                |

How the harder cases are decided:

- **Untouched code vouches for itself.** A piece learned on a commit that was reverted, or on another branch, still holds when all the code it is tied to is here, exactly as it was. Knowledge that has nothing to do with the revert survives it.
- **Work that wasn't committed yet.** A piece is written before its code is committed, so `at` is the commit before. Crosstie looks for the commit that brought the tied code: when that one is reverted the piece is `undone`, and when no commit here ever had that code it is `elsewhere`.
- **The same change under another id.** A commit counts as here when
  - a `landed` event says so, or a commit here says it was picked from it (`cherry-pick -x`),
  - a commit here has the same patch (cherry-pick, rebase), or the whole change of a branch that holds it (squash),
  - the branch and a commit here ended with exactly the same files (reordered, split, squashed by hand),
  - one commit here has the same author, author's time and title, and changed a file of the same name: a pick or a rebase that had a conflict,
  - git's reflog on this machine says that `git commit --amend` or a rebase replaced it. A commit that was dropped in an interactive rebase doesn't count.

  A squash that was changed on the way in, without a `landed` event, can't be recognised: a piece without ties learned on that branch is then `elsewhere`, and says so.
- **Reverts** are found by git's own words in the message, by GitHub's ("Reverts owner/repo#12"), by a patch that is the exact inverse, or by a commit after which every file is as it was some commits ago. The revert of a merge undoes its whole branch. Reverting the revert, or doing the change again, brings the pieces back. Several commits taken back in one, with other work in between and no word of it in the message, aren't seen: tied pieces are then in `check`, others still hold.
- **Code that only moved** still holds its pieces, and they say where it is now: the sentence may name the old place.
- **Which is newer** follows the history first. Only for commits on parallel branches, or for one commit, the clock decides.
- **A confirmation clears `shaken`** when it was made after the premise fell. Until something else falls, the piece stands on its own.
- **`outside` pieces and events** never replace, refute, confirm or withdraw what a person or an agent wrote.
- **A shallow clone** can't answer for commits before its edge. Untied pieces from there are in `check`, not `elsewhere`.
- **A partial clone** is read without asking the remote for the log. Code that isn't there, and can't be fetched, never makes a piece `holds`.
- **Clocks** differ between machines. Whoever writes about a piece knows what was said about it before, so the new event's time is at least a millisecond later than all of that, even if another machine wrote it with a clock a year ahead.
- **Before the first commit** there is no commit to name, so an untied piece from then counts everywhere. The same goes for one written on an orphan branch before its first commit.

What follows from this:

- **Switch branch, and memory switches with it.** Two agents on two branches never poison each other. Merging the branches merges what they know.
- **Revert a commit, and what was learned from it goes too**, with everything that rested on it. A 2026 survey of 435 papers on agent memory names this as an open problem for coding agents: "bind the agent's persistent memory to the codebase's own rollback semantics" ([arXiv 2606.30306](https://arxiv.org/abs/2606.30306), section 10.6).
- **Check out last month's commit, and you get what was known then.**
- **A stale piece says so.** It isn't served as fact, and it isn't thrown away either.
- **Pieces can prove themselves.** A piece may carry a `proof`, a command that exits 0 while it is true. When the code under it changes, running the proof confirms or refutes it without a model.

## Borrowed, and new

| From                                                            | What                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [MemStrata, arXiv 2608.20685](https://arxiv.org/abs/2608.20685) | The same subject with a new value retires the old one by rule, not by similarity (`slot`) |
| [PACMI, arXiv 2610.05732](https://arxiv.org/abs/2610.05732)     | When a premise falls, what rests on it is marked too (`because`)                          |
| [Rekal, arXiv 2607.14390](https://arxiv.org/abs/2607.14390)     | Git as the only transport                                                                 |
| [Agensh](https://github.com/microsoft/agensh)                   | Short typed notes shared by a team, and failed attempts as first-class knowledge          |

We found no system that computes validity from the commit graph, so branch, merge, revert and time travel apply to memory. "We found none" is a statement about one night's search, not proof that none exists.

## Data

One event per line, canonical JSON (keys sorted, no spaces). An event's id is the first 26 characters of the base32 SHA-256 of the event without its id. The same event twice is one event, so two logs merge by set union, in any order.

```ts
type Event =
	| { t: "piece"; kind; claim; why?; slot?; value?; ties; from: string[]; proof?; at; by; on }
	| { t: "confirm"; piece; ties; at; by; on; how: "read" | "proof" | "person" }
	| { t: "refute"; piece; reason; at; by; on }
	| { t: "withdraw"; piece?; run?; reason; by; on }
	| { t: "landed"; from: sha[]; to: sha; on } // squash or rebase: these commits became that one
	| { t: "seen"; run; pieces: string[]; at; on }; // what a run was shown, so an answer can be traced back
```

- `kind`: `fact`, `decision`, `rule`, `failed` (tried, doesn't work), `question`, `howto`.
- `claim`: one sentence, at most 240 characters, that makes sense on its own. `why`: the reason or the detail, at most 2000.
- `slot` and `value`: `server.port` and `8787`. A later piece with the same slot replaces the earlier one on every commit where both are present.
- `ties`: what in the code it is about. `{ path, symbol?, lines?, hash }`. The hash covers the symbol's text (or the lines, or the whole file) with whitespace folded, so reformatting doesn't disturb it, and a function that only moved is found again by its name or by its hash.
- **A tie covers no more than the claim needs, where the claim leaves no doubt.** "open in src/a.ts takes a path" can only be made false by the signature of `open`, so such a tie gets `signature: true`, and an edit in the body doesn't put it in `check`. "port in src/a.ts is 8787", tied to the whole file, is tied to `port`. `aim.ts` decides, by a small grammar that has to account for every word: what something is called, where it is, which parameters it takes, or a name and its value. Anything else, a piece that isn't a `fact`, and one with a `why`, stays tied to all that its writer named. Signatures are known for JavaScript, TypeScript and Python. A Crosstie from before this compares such a tie with the whole symbol, so there it is in `check`.
- `from`: ids of the pieces it rests on. `at`: the commit it was learned on, empty in a repository without commits. `on`: time, ISO 8601. `by`: `{ agent, model?, run?, task?, trust }`, where trust is `person`, `agent` or `outside` (it came from a web page or an issue). `outside` pieces are never served as instructions.

**Where it lives.** In git, on the ref `refs/crosstie/log`, never in the working tree: no file to update, no merge conflicts, no noise in diffs. `crosstie sync` fetches and pushes that ref and merges by union. What is under `.git/crosstie/` is derived, and can be deleted: the index of the log, what each commit did and was built on, and what each version of a file has in it. All of that never changes once it is known, but for the history of a shallow clone or of replaced commits, which is read again.

Inside the ref, an event is a line in `2026-07/14/k.jsonl`: its day, then the first character of its id. Lines are sorted, so the tree depends on the set of events and nothing else. Two clones with the same events have the same tree, joining two logs is a union of lines, and an append writes one small file. Lines that can't be used (cut off, forged, from a newer version) stay where they are, and are reported. An append moves the ref only if it is still where it was, and tries again otherwise, so processes that write at once lose nothing.

**Uncommitted work.** `at` is HEAD, and `ties` hash the working tree. While HEAD hasn't moved past `at`, ties compare with the working tree.

## Reading it

`recall({ query?, files?, task?, budget })` returns the pieces worth reading, within a token budget:

1. Seeds: full-text match (SQLite FTS5) on the query; pieces tied to the files or symbols given; pieces from the task and the tasks it depends on.
2. Spread along ties: personalized PageRank over the graph of pieces, files, symbols, commits and tasks.
3. Drop what doesn't apply here (`elsewhere`, `undone`, `withdrawn`, `replaced`, `refuted`). `check` and `shaken` stay, marked, ranked lower.
4. `rule` and `failed` pieces tied to the files being touched always come first.
5. Pack to the budget, near-duplicates once, in a stable order so prompt caches keep working.

What `recall` writes for an agent: rules and dead ends of the files first, then the rest in the order it was learned. A piece that isn't `holds` says so and why. Text with trust `outside` comes last, quoted line by line, and never as a rule. The start of an id is enough wherever an id is asked for.

`since(run)` returns only what changed since that run last looked: first the pieces it was shown or wrote that no longer stand as they did, then what is new. What a run knew is kept in `.git/crosstie/looks`, because it also depends on uncommitted work. Without that file it is worked out from the log. That is how a long-running agent stays current without re-reading anything.

## Writing it

`remember(...)` refuses a claim that repeats a piece that holds, and answers with that piece instead. "Repeats" is strict, because losing something new is worse than keeping something twice: every word of meaning must be in the old piece, in the same order, and a "not", a number or a condition must match. A claim that repeats a stale piece takes its place. It refuses a claim that nobody could understand later ("it crashes", "as discussed") and says how to fix it, and text that looks like a key. It reports likely contradictions. Structure (commits, files that change together, which task touched what) comes from git by rule, without a model.

## Surfaces

- Library: `import { open } from "crosstie"`.
- CLI: `crosstie init | remember | recall | since | show | why | log | check | confirm | refute | withdraw | landed | prove | graph | sync`.
- MCP server: `crosstie mcp`, so Claude Code, Codex, Cursor and others share one memory.

## Does it work?

`pnpm --filter crosstie bench` replays a real repository's history, takes atomic values from the code (exported constants, versions, ports, renamed functions) as they change, and asks for each current value at sampled commits, branches and reverts. It compares serving stale values for: a notes file with full-text search, newest-wins, slots alone, notes committed with the code, and Crosstie. No model is involved, so anyone can rerun it. Results, including where it loses, are in [bench.md](bench.md).
