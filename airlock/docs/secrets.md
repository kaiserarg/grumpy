# Hiding secrets

Before text leaves the server, `connector/src/secrets.ts` replaces what looks like a secret with a marker such as `[hidden: looks like an AWS key]`. **This is best effort.** It knows common formats and names, and an agent that sets out to get a secret from a table it may read can get around it. The real limit is what the policy lets agents read, and the rights of the database's reading role.

## What is recognized

- By format: AWS access keys, and the secret key right after one. GitHub, GitLab, Stripe, Slack, Anthropic, OpenAI, Google, npm, PyPI, Hugging Face, DigitalOcean, Shopify, SendGrid and age keys, our own agent tokens, JWTs, Telegram bot tokens, Slack and Discord webhook addresses, and bcrypt, crypt and Argon2 hashes.
- Private key blocks, also cut off at either end, or two or more full lines from the middle of one.
- Passwords in addresses (`postgres://user:password@host`), bearer tokens, `Authorization` and `Cookie` headers.
- By name: values of anything called password, secret, token, credential, API key and the like, in env files, JSON, YAML, INI, connection strings, SQL, addresses and program options, including the short ones of `mysql`, `redis-cli`, `sshpass` and `curl`. In query results, whole cells in a column with such a name, or beside one.
- The formats that have a fixed start, and JWTs, also when broken over several lines, with a time before each.

When in doubt it hides too much. Common forms of program code after such a name, such as `password = readPassword()` or `token: string`, are left, so that agents can read programs and write them back. A file with a hidden secret can be read, but not written back.

## What is not

- Random text without a known start or a telling name, such as an AWS secret key alone, or an API key called `X`.
- Anything encoded or changed: base64 of a whole file, hex, compressed data, a column selected in pieces, reversed, joined with other text, or given another name in SQL. An SQL error can quote a value too, as when text is turned into a number.
- Formats of services that aren't in the list, including Azure, Twilio and Cloudflare, unless the name gives them away.
- Passwords in plain sentences ("the password is ..."), in `.pgpass`, and named passwords broken over two lines.
- A token with color codes or invisible characters in the middle.
- Text in other encodings than UTF-8, and pictures.
- Personal data. Names, addresses and card numbers are not secrets here.
- Hashes in a plan. `before` and `after` cover the real content, so someone with the service's data could try out guesses for a short password in a file they otherwise know.

## Hidden parts in what a person approves

See "When a preview hides something" in [gate.md](gate.md).

## For who writes an operation

- Return raw text. `hideInOutput`, `hideInPlan` and `hideSecrets` are applied in one place, before the plan is hashed and before anything is sent. Error messages, reasons and summaries go through `hideSecrets` too.
- Hide first and shorten after. A secret cut in half may not look like one. For a part of a file, read at least 16 KB more on both sides and use `hideInPart`.
- For a program's arguments use `hideInArguments`.
- Refuse new content for which `hasMarker` is true: it would replace a real secret with the marker.

## Containers and processes

Inspecting a container gives the names of its environment variables and never their values. Labels and program arguments keep their values, except those that look like a secret. Container logs are read a little further back than what is returned, so a secret at the cut is still recognized. Color codes and control characters are taken out first.
