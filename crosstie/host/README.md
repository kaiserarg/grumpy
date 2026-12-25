# Your memory, for every chat

This puts [Crosstie](..) on your own Cloudflare account, so that Claude, ChatGPT and your computers use one memory. It is for one person: whoever has the key can read and write everything.

## Set it up

You need a Cloudflare account. In this repository, after `pnpm install`:

```sh
cd crosstie/host
pnpm exec wrangler login   # opens a browser
pnpm new-key               # makes your key, shows it once and gives it to Cloudflare
pnpm run deploy            # says at the end where it is
```

Put the key in your password manager. Open the address and type the key: you see the map, empty for now. A new key from `pnpm new-key` doesn't disconnect what is connected. For that, open "Connected".

To try it without Cloudflare, on this computer only: `pnpm new-key --local`, then `pnpm start`. Chats on the web can't reach that, but Claude Code can.

## Connect

| What                | How                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------- |
| Claude, web and app | Settings, Connectors, add a custom connector with `https://YOUR-ADDRESS/mcp`                |
| ChatGPT, on the web | Turn on developer mode, then under Plugins add a custom MCP server with the same address    |
| Claude Code         | `claude mcp add --transport http crosstie https://YOUR-ADDRESS/mcp`, then `/mcp` to sign in |
| A computer          | `crosstie host https://YOUR-ADDRESS`, then `crosstie share` in each project                 |
| Any other MCP app   | The same address, if it can sign in with OAuth                                              |

The app sends you to your host, which shows who asks. Type the key and allow it. If Claude doesn't use the memory by itself, say "ask Crosstie" once, or put that into the instructions of your project there.

[Claude](https://claude.com/docs/connectors/building/authentication) offers custom connectors on all plans. For ChatGPT, OpenAI's [help page](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) names Business, Enterprise and Edu for apps that also write, on the web. Whether Plus and Pro may write isn't clear from it. Read on 2026-12-25.

## What it costs

It is made to fit Cloudflare's free plan, which has [100,000 requests and 5 million rows read a day](https://developers.cloudflare.com/durable-objects/platform/pricing/). One person's memory should stay far below that. Over the limit, the free plan answers with errors until the next day and doesn't bill you.

## What is checked, and what isn't

The tests run the real service in Cloudflare's own runtime on this machine. They sign in the way Claude and ChatGPT describe it, with copies of the documents by which those two identify themselves, and use the tools over the 2025 and the 2026 version of MCP. The sign-in and the pages were looked at in Chromium.

It hasn't yet run on Cloudflare itself, and neither Claude nor ChatGPT has connected to it.

## Keep a copy

`crosstie export > memory.jsonl` in a shared project writes out all of it. Every computer that shares a project has a full copy as well. Withdrawn pieces and deleted pages stay in the database. Don't put secrets in it.
