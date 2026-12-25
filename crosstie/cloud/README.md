# Crosstie in the cloud

The paid way to keep a [Crosstie](..) memory: reachable from Claude and ChatGPT on the web and the phone, and the same on every computer. The free way is on your own computer, and needs none of this.

This page is for whoever runs the service. It isn't open to anyone yet.

## Turn it on, with test payments

1. **Cloudflare.** In this repository, after `pnpm install`: `cd crosstie/cloud && pnpm exec wrangler login`.
2. **Google**, for signing in. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), make an OAuth client of the kind "Web application" with `https://YOUR-ADDRESS/back` as redirect address. Put its id into `GOOGLE_ID` in `wrangler.jsonc`.
3. **Stripe**, in test mode. Make a product with a monthly price. Put the price's id into `STRIPE_PRICE`, and what people read about it into `PRICE`. Turn on the customer portal, where they stop paying.
4. **Secrets.** `wrangler secret put` asks for each and doesn't show it. Never put one into a file here: this repository is public.

   ```sh
   openssl rand -base64 48 | pnpm exec wrangler secret put SEAL   # seals cookies and codes
   pnpm exec wrangler secret put GOOGLE_SECRET
   pnpm exec wrangler secret put STRIPE_KEY                       # sk_test_… or rk_test_…
   pnpm exec wrangler secret put FREE_FOR                         # optional: email addresses that needn't pay, such as yours
   ```

5. `pnpm run deploy` says where it is. Pay with Stripe's [test card](https://docs.stripe.com/testing) 4242 4242 4242 4242.

A new `SEAL` signs every browser and computer out. Chats stay connected.

**For real money**, a live key isn't enough: `PAYMENTS` has to say `live` too. Before that you need terms, a privacy notice, and someone who answers mail, and taxes on what you sell are yours to sort out. None of these are here.

## Connect

| What                | How                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------- |
| Claude, web and app | Settings, Connectors, add a custom connector with `https://YOUR-ADDRESS/mcp`                |
| ChatGPT, on the web | Turn on developer mode, then under Plugins add a custom MCP server with the same address    |
| Claude Code         | `claude mcp add --transport http crosstie https://YOUR-ADDRESS/mcp`, then `/mcp` to sign in |
| A computer          | "Connect a computer" on your page, then `crosstie share` in each project                    |
| Any other MCP app   | The same address, if it can sign in with OAuth                                              |

[Claude](https://claude.com/docs/connectors/building/authentication) offers custom connectors on all plans. For ChatGPT, OpenAI's [help page](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) names Business, Enterprise and Edu for apps that also write, on the web. Whether Plus and Pro may write isn't clear from it. Read on 2026-12-25.

## What it costs to run

Prices read on 2026-12-25.

- **Trying it out** should fit Cloudflare's free plan: [100,000 requests, 5 million rows read and 100,000 rows written a day, 5 GB in all](https://developers.cloudflare.com/durable-objects/platform/pricing/), and [1,000 writes a day](https://developers.cloudflare.com/kv/platform/limits/) to the store that has the chats' sign-ins. Over a limit it answers with errors until the next day, for everybody.
- **With people who pay**, take Workers Paid: from $5 a month, with a million requests to Durable Objects and 5 GB in it, then $0.20 for each GB.
- **Stripe** in the US keeps [2.9% and $0.30 of a payment by card, and 0.7% for subscriptions](https://stripe.com/pricing). Of $4 that is about $0.44, of $36 once a year about $1.60.

So the first two people at $4 pay for the $5. One person can keep at most 1 GB.

## What is checked, and what isn't

The tests run the real service in Cloudflare's own runtime on one machine, with stand-ins for Google and Stripe. They sign in the way Claude and ChatGPT describe it, with copies of the documents by which those two identify themselves, and use the tools over the 2025 and the 2026 version of MCP. They try to get from one account into another, change cookies, press buttons from another site, stop paying, move a memory both ways, and delete one. The pages were looked at in Chromium.

On Cloudflare itself it was put online on 2026-12-25 without a sign-in, and let nobody in. Nothing more was tried there yet. Google, Stripe (in test mode too), Claude and ChatGPT have not been connected to it. Nobody from outside has looked at its security.

## What stays

Withdrawn pieces and deleted pages stay in a memory until its owner deletes all of it, which is on their page. After that, their email address and the link to their payment are still there, so that they can stop paying. Tell people not to keep secrets in it.
