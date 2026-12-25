# Crosstie: one place that says what is true

Agents keep a project's context in documents: a plan, a spec, a CLAUDE.md. Someone has to keep rewriting them, they go stale silently, and two of them disagree. Crosstie has no documents. It keeps small **pieces**, tied to each other and to the code they describe, and works out from those which of them hold _right now_.

## Two kinds of truth

|             | About the project                  | About code                             |
| ----------- | ---------------------------------- | -------------------------------------- |
| For example | "The trial lasts 14 days."         | "The limit is checked in `invite`."    |
| Written by  | Product agents and people          | Coding agents, mostly                  |
| Depends on  | The last decision                  | The commit you are on                  |
| Replaced by | A newer answer to the same subject | A newer piece, or a change of the code |

A piece about the project (`scope: "project"`) has no commit and no ties to code. It is the same on every branch and in every repository. A piece about code belongs to a repository, and git decides whether it holds. They meet in `from`: a note about code can rest on a decision, so changing the decision points at the code to look at.

**A subject has one answer.** `pricing.trial` is a subject, `pricing` the area it is in. `decide` refuses a second answer unless it names the one it replaces. The database checks that again in the same transaction that writes it, so of two agents that settle a subject at once, one does and the other is told. Old answers stay, with their reasons.

**Coding agents ask.** They can't write, refute or withdraw what is true for the project. `question` puts a question or an objection beside the subject. It stays open until an answer comes after it, also when that is the same answer again.

**Code can disagree.** When a note about code has the same subject and another value than the decision, `ask` and the map show both.

**A premise that is only elsewhere doesn't shake a decision.** What is decided would otherwise depend on the branch of whoever asks. A premise about code that _changed_ does put a decision in doubt, and that is seen from the folder it is looked at in.

## Why not in git

It was, on a ref of its own. That fits what agents learn about code, and still does: git is still asked which of that holds. It doesn't fit decisions:

|                             | On a git ref                                                             | In one database            |
| --------------------------- | ------------------------------------------------------------------------ | -------------------------- |
| One answer                  | Each clone has its own until someone syncs, and then both answers are in | Checked when it is written |
| Several repositories        | One log each                                                             | One project                |
| Agents without a repository | Left out                                                                 | Work as well               |
| A public repository         | Whoever clones it can fetch what you decided                             | Stays with you             |
| Goes along with a clone     | Yes, with `sync`                                                         | No: `export` and `import`  |
| Other machines              | Yes, through the remote                                                  | Yes, through the cloud     |

SQLite, because it is in Node, needs no server, and many processes can use one file. A graph database would add a server or a dependency for what a few hundred to some thousand pieces don't need: the graph is walked in memory.

## More than one computer, and chats

The memory is on your computer, for free, or also in the cloud, which is paid. A chat like Claude or ChatGPT talks to an MCP server from its maker's servers, so it needs one with a public address. That is the [cloud](../cloud): a Cloudflare Worker with **one Durable Object for each person**, which has a SQLite database of its own. It runs the same code as your computer, only without git.

**The cloud holds the truth for what is shared.** Each computer has a copy, and the log of events is all that goes between them:

- _Reading_ first fetches what is new. If the cloud doesn't answer, the copy is read, and says that it may be out of date.
- _Settling a subject_ happens in the cloud. It checks the one answer in the transaction that writes it, as the database on one computer does. Without a connection it is refused, not queued: two answers would be found out only later.
- _All else_, like notes, questions and pages, is written here and sent when the cloud answers. It doesn't compete for a subject.
- What a run has looked at is never sent.

We could have merged two databases that both decide, as with git. Then one subject has two answers until they meet, which is what this was built to end. A tunnel to a computer at home needs that computer to be on.

**Code that isn't on this machine.** The cloud has no repositories, and one computer may lack one that another has. Notes about such code are in `check`, and say that the code isn't here. They don't shake a decision that rests on them, because not seeing isn't the same as changed.

**Who gets in.** People sign in with Google, so there is no password to keep. Whose memory it is comes only from what the service itself sealed or issued after that: a cookie, a computer's token, or a chat's OAuth grant. It is never taken from an address or a form. Because each person has a database of their own, a query can't reach another's by mistake. Chats sign in with OAuth 2.1 and PKCE: Claude and ChatGPT say who they are with a client metadata document, others can register themselves. You see who asks and where it leads before you allow it. A computer trades a code from your page, which works once and for ten minutes, for a token of its own. `/connected` lists all of them and takes any of them back. Only hashes of these are kept.

**Paying.** Stripe takes the money, on its own pages, so no card number comes here. We ask Stripe how a subscription stands, once a day and after paying, instead of waiting to be told: that is one public address less. If Stripe doesn't answer, nobody is locked out. Who no longer pays can read and download, but not write. Real money moves only with a live key _and_ `PAYMENTS` set to `live`.

**What this doesn't protect from.** Whoever runs the cloud can read what is in it. It is encrypted on Cloudflare's disks, not from its owner.

**What a chat may do.** All that a product agent may, in all of that person's projects. The tools say whether they only read, so that a chat can ask before others. What this doesn't stop: a chat that reads a web page with hidden orders in it can be talked into writing something false here, or into telling what it read. Nothing is lost by it, because old answers stay, but look at what a chat wants to write before you allow it.

## Pages

A page is a text for people that a chat wrote from the memory and saved. It is an event (`page`, and `unpage` to delete it), not a piece: `ask` and `recall` never return one. Its statements name pieces, as `[a1b2c3d4]`. Saving refuses a name that no piece has, and marks a statement without any. When a named piece is replaced or doubted, the page says so beside the statement. Whether the text says what its pieces say is not checked: that is up to the model, and you can open each one.

## What holds

What follows is about pieces about code, unless it says otherwise.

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
| [Rekal, arXiv 2607.14390](https://arxiv.org/abs/2607.14390)     | Memory that belongs to a repository                                                       |
| [Agensh](https://github.com/microsoft/agensh)                   | Short typed notes shared by a team, and failed attempts as first-class knowledge          |

We found no system that computes validity from the commit graph, so branch, merge, revert and time travel apply to memory. "We found none" is a statement about one night's search, not proof that none exists.

## Data

One event per line, canonical JSON (keys sorted, no spaces). An event's id is the first 26 characters of the base32 SHA-256 of the event without its id. The same event twice is one event, so two logs merge by set union, in any order.

```ts
type Event =
	| {
			t: "piece";
			kind;
			scope?: "project";
			claim;
			why?;
			slot?;
			value?;
			against?: string[];
			sources?: string[];
			ties;
			from: string[];
			proof?;
			at;
			by;
			on;
	  }
	| { t: "confirm"; piece; ties; at; by; on; how: "read" | "proof" | "person" }
	| { t: "refute"; piece; reason; at; by; on }
	| { t: "withdraw"; piece?; run?; reason; by; on }
	| { t: "landed"; from: sha[]; to: sha; on } // squash or rebase: these commits became that one
	| { t: "page"; page; title; question?; body; cites: { id; state }[]; by; on } // the newest of a page counts
	| { t: "unpage"; page; by; on }
	| { t: "seen"; run; pieces: string[]; at; on }; // what a run was shown, so an answer can be traced back
```

- `kind`: `fact`, `decision`, `rule`, `failed` (tried, doesn't work), `question`, `howto`.
- `claim`: one sentence, at most 240 characters, that makes sense on its own. `why`: the reason or the detail, at most 2000.
- `slot` and `value`: the subject, and what it comes down to if that is one value. For a decision, `pricing.trial` and `14`. `against` has what was turned down, `sources` where it comes from. For code, `server.port` and `8787`. A later piece with the same slot replaces the earlier one on every commit where both are present.
- `ties`: what in the code it is about. `{ path, symbol?, lines?, hash }`. The hash covers the symbol's text (or the lines, or the whole file) with whitespace folded, so reformatting doesn't disturb it, and a function that only moved is found again by its name or by its hash.
- **A tie covers no more than the claim needs, where the claim leaves no doubt.** "open in src/a.ts takes a path" can only be made false by the signature of `open`, so such a tie gets `signature: true`, and an edit in the body doesn't put it in `check`. "port in src/a.ts is 8787", tied to the whole file, is tied to `port`. `aim.ts` decides, by a small grammar that has to account for every word: what something is called, where it is, which parameters it takes, or a name and its value. Anything else, a piece that isn't a `fact`, and one with a `why`, stays tied to all that its writer named. Signatures are known for JavaScript, TypeScript and Python. A Crosstie from before this compares such a tie with the whole symbol, so there it is in `check`.
- `from`: ids of the pieces it rests on. `at`: the commit it was learned on, empty in a repository without commits. `on`: time, ISO 8601. `by`: `{ agent, model?, run?, task?, trust, role? }`, where trust is `person`, `agent` or `outside` (it came from a web page or an issue). `outside` pieces are never served as instructions.

**Where it lives.** In `~/.crosstie/crosstie.db`, one table of events for all projects, only ever added to. What is shared is in the cloud too. Beside each event is the repository it was written in. That isn't part of the event or its id. A repository is known by a mark in its `.git` folder (`crosstie/id`), by where it is, and by where it was cloned from. So clones and worktrees are one, and it keeps its memory when it is moved or gets a remote. Each repository is looked at where it is on this machine. If it isn't there, what is known about its code is in `check`.

The rest of `.git/crosstie/` is derived, and can be deleted: what each commit did and was built on, and what each version of a file has in it. All of that never changes once it is known, but for the history of a shallow clone or of replaced commits, which is read again.

A log on `refs/crosstie/log`, from an older Crosstie, is taken over when the repository is opened, and again when it has grown. Lines that can't be used (cut off, forged) are left out.

**Uncommitted work.** `at` is HEAD, and `ties` hash the working tree. While HEAD hasn't moved past `at`, ties compare with the working tree.

## Asking

`ask(question?)` finds, in this order: the subject by its name, with its one answer, why, what was turned down, open questions, code that differs, and earlier answers; an area, with all its answers; the closest pieces by words, through `recall`; and with no question, everything by subject.

`picture(on?)` gives every piece as it stands, or stood at some moment: the events up to then, and for code the last commit before it. The map draws that. It is a page that Crosstie serves on this machine only. It can't change anything. What a card rests on is to its left, areas are rows, and choosing a card lights up all it leans on and all that leans on it.

## Reading for a task

`recall({ query?, files?, task?, budget })` returns the pieces worth reading, within a token budget:

1. Seeds: full-text match (SQLite FTS5) on the query; pieces tied to the files or symbols given; pieces from the task and the tasks it depends on.
2. Spread along ties: personalized PageRank over the graph of pieces, files, symbols, commits and tasks.
3. Drop what doesn't apply here (`elsewhere`, `undone`, `withdrawn`, `replaced`, `refuted`). `check` and `shaken` stay, marked, ranked lower.
4. `rule` and `failed` pieces tied to the files being touched always come first.
5. Pack to the budget, near-duplicates once, in a stable order so prompt caches keep working.

What `recall` writes for an agent: rules and dead ends of the files first, then the rest in the order it was learned. A piece that isn't `holds` says so and why. Text with trust `outside` comes last, quoted line by line, and never as a rule. The start of an id is enough wherever an id is asked for.

`since(run)` returns only what changed since that run last looked: first the pieces it was shown or wrote that no longer stand as they did, then what is new. What a run knew is kept in `~/.crosstie/looks`, because it also depends on uncommitted work. Without that file it is worked out from the events. That is how a long-running agent stays current without re-reading anything.

## Writing it

`remember(...)` refuses a claim that repeats a piece that holds, and answers with that piece instead. "Repeats" is strict, because losing something new is worse than keeping something twice: every word of meaning must be in the old piece, in the same order, and a "not", a number or a condition must match. A claim that repeats a stale piece takes its place. It refuses a claim that nobody could understand later ("it crashes", "as discussed") and says how to fix it, and text that looks like a key. It reports likely contradictions. Structure (commits, files that change together, which task touched what) comes from git by rule, without a model.

## Surfaces

- Library: `import { open } from "crosstie"`.
- CLI: `crosstie --help` lists the commands.
- The map and the pages: `crosstie map`, or in any browser at the cloud's address.
- MCP server: `crosstie mcp` for coding, `crosstie mcp --as product` for deciding, so Claude Code, Codex, Cursor and others share one memory.
- MCP over the web: `/mcp` in the cloud, for Claude, ChatGPT and other chats.

## Does it work?

`pnpm --filter crosstie bench` replays a real repository's history, takes atomic values from the code (exported constants, versions, ports, renamed functions) as they change, and asks for each current value at sampled commits, branches and reverts. It compares serving stale values for: a notes file with full-text search, newest-wins, slots alone, notes committed with the code, and Crosstie. No model is involved, so anyone can rerun it. Results, including where it loses, are in [bench.md](bench.md).
