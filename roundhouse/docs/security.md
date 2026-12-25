# Security

Who might try what against the hub, what stops it, and what we live with. "Test" names the file that tries it: in `test/server`, or in `test/browser` for `.spec.ts`. Last gone through on 2026-12-25: the page, `/api`, `/v1` and `/mcp`. The agents' sandbox, engine builds and downloads are a review of their own, and not covered here.

## Who we think of

- A web page you visit, which can send requests to 127.0.0.1.
- Another user of this computer.
- A program you gave an app key.
- Text that a stranger wrote: a repository, a web page, a model's answer, a provider's error.

A program that runs as you can read the hub's files, its master key too. The hub can't defend against that.

## Tried, and held

| Tried                                                                                      | What stops it                                                                    | Test                         |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------- |
| Another site's page, `Origin: null`, another port of this machine                          | Origin has to be our own                                                         | attacks, guard               |
| A name that points to 127.0.0.1 (DNS rebinding), look-alike names                          | Host has to be 127.0.0.1, localhost or [::1]                                     | attacks, guard               |
| An absolute request address, two Host headers                                              | 421                                                                              | by hand                      |
| `/%61pi`, `/x/../api`, `/api%2F`, `//api`, `/../` for a file                               | Sign-in is asked, or only the page's own HTML comes back                         | by hand                      |
| The sign-in link a second time, a guessed cookie                                           | Works once; only hashes are kept                                                 | guard                        |
| The page's cookie at `/v1` and `/mcp`, no key, a wrong key                                 | They only take an app key                                                        | mcp, gateway                 |
| An app kept to this machine asking for a cloud model                                       | Refused by the router, not only by the list                                      | gateway                      |
| A provider's address with `file:`, a sign-in in it, or http across the internet with a key | Refused                                                                          | attacks                      |
| A provider that redirects                                                                  | Not followed, so key and text stay                                               | attacks                      |
| A provider that repeats the key in its errors                                              | Taken out before the page, the app, the ledger and the export                    | attacks                      |
| Script, frames, styles, `javascript:` and `data:` links in an answer or a title            | Shown as text; pictures become links; the page's policy allows no foreign script | attacks.spec.ts, chat-blocks |
| Instructions to a model in chat                                                            | Chat offers no tools, so an answer can only be read                              | by reading the code          |
| An app leaving a command to run, or starting work on the board                             | `/mcp` takes ideas and notes, never `proof`                                      | mcp                          |

## Tried, and fixed

Each has a test in `attacks.test.ts` that failed before.

- 300 kB of `KEY_KEY_…` in any text for a cloud model stopped the whole hub for two minutes, while it looked for secrets. A file in a repository was enough.
- A key in a tool's description or in the wanted format went to the cloud unhidden.
- With the hub on Local only, an app that asked for `auto:best` reached the cloud.
- In a `ROUNDHOUSE_HOME` that others may open, they could read the database.
- `/api` read bodies of any size into memory.
- A deeply nested request failed as if the model were at fault.
- A request passed on to OpenRouter could name more `models`, past the ones turned on here and their prices.
- A chat answer of thousands of nested quotes broke its conversation's page for good.
- 100 kB of `[[[…` as a first message stopped the hub for ten seconds, to find a title.
- A provider that never ended its line made the hub slow, and could fill its memory.
- The page's policy left out `base-uri`, `form-action` and `object-src`.

## Accepted

- **Cookies don't know ports.** A server on another port of 127.0.0.1 that you open in the same browser gets the hub's cookie, and could use it. Open strangers' pages under `localhost` or in another browser profile.
- **A local server is trusted by its port.** Whatever answers like a model server on 11434, 1234, 8000 or 8080 is added as local, and may be sent private text. On a computer you share, look at the Models page.
- **An app with "projects" on writes memory** that agents later read, under the app's name. It can mislead them. Give it only to programs you trust.
- **An app's limit counts what was used**, so one request can go over it. A model without a known price doesn't count in dollars.
- **Secrets are found by their shape.** A password in a sentence goes through. Pictures and files aren't searched.
- **A link in an answer can carry what the conversation says** to its site, when you press it.
- **An old backup brings back its app keys and sign-ins**, also ones removed since. Look at Settings, Other apps after going back.
- **The hub sets only its own files' permissions.** A `ROUNDHOUSE_HOME` you made yourself keeps the folder's: agents' copies of your code are in there.
