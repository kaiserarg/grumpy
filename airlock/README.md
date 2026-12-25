# Airlock (working title)

A safe door between AI coding agents and people's own servers and databases. An agent asks for a typed operation, such as "set these 37 orders to paid". A person sees exactly what would change and approves it on their phone. A restore point is saved first, and most changes can be undone.

**Early preview: do not use on production until an outside security review.** It controls only what goes through it. An agent that also has a cloud key, an SSH key or a database password can still go around it.

It has three parts:

- **The app**: a website and an API in one Cloudflare Worker, with a D1 database for accounts, and a Durable Object for each workspace that keeps its operations and connections. It also has workspaces with roles, billing with Stripe (off until you set it up), and a page for the business owner.
- **The connector**: a program on the customer's own server, in `connector/`. It checks everything for itself and doesn't trust the app. [How to install it](connector/README.md).
- **The agents' address**, `/mcp`, for Claude Code, Codex, Cursor and others.

[docs/gate.md](docs/gate.md) says how a change travels and which rules never bend. [docs/findings.md](docs/findings.md) is what our own attack team found, and what is still open. The name is a working title, in one place: `src/shared/product.ts`. Nobody has checked it for trademarks.

## See it work

With Docker running and Node.js 22.18 or newer:

```sh
pnpm install
pnpm try
```

That starts everything on this machine: the app, a throwaway Postgres with a made-up shop, a connector, an account and an agent's token. It prints what to open and what to paste into Claude Code. Ctrl+C deletes it all. Never point it at a real server.

## Work on it

```sh
pnpm dev                 # http://localhost:5173, with a database on your machine
```

| Command            | What it does                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`       | Lint, types, API tests and a build. Everything must pass to merge                                                                              |
| `pnpm fix`         | Formats, and fixes what lint can fix                                                                                                           |
| `pnpm e2e`         | Uses the built app in Chromium, at desktop and phone size, with a database of its own                                                          |
| `pnpm test:docker` | The connector's tests against a throwaway Postgres and container                                                                               |
| `pnpm test:path`   | The whole path for real: an agent, the app, a phone's browser and a connector, also as installed with `install.sh`. Needs Docker and a browser |

`pnpm e2e` needs a browser once: `pnpm exec playwright install chromium`, or set `CHROMIUM_PATH` to one you have. Add the name of a test to run only that one: `pnpm e2e -g "sign up"`.

## Where things are

| Folder                   | What's in it                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `src/worker/routes/`     | The API, one file per subject, joined in `src/worker/index.ts`                                |
| `src/gate/`              | What the app, the connector and the browser agree on: operations, rules, messages, signatures |
| `src/worker/gate/`       | The Durable Object of each workspace: its operations, and who is connected                    |
| `src/worker/mcp/`        | What agents connect to                                                                        |
| `connector/`             | The program on the customer's server, and how to install it                                   |
| `testbed/`               | The made-up shop for tests                                                                    |
| `src/worker/session.ts`  | Sign-in, and the checks for workspace membership and admin rights                             |
| `src/shared/schemas.ts`  | What requests look like, used by the API and the forms                                        |
| `src/web/pages/`         | One file per page. Routes are in `App.tsx`, the menu in `Shell.tsx`                           |
| `src/web/settings.tsx`   | The settings and account pages, one line each                                                 |
| `src/web/public.tsx`     | The public pages, which are built into ready-made HTML                                        |
| `src/web/content.ts`     | The public pages' words, first drafts                                                         |
| `src/shared/product.ts`  | The product's name, description and web address                                               |
| `src/web/components/ui/` | shadcn components. Add more with `npx shadcn add NAME`                                        |
| `migrations/`            | The database, one numbered file per change                                                    |
| `claudeagensh/`          | The team setup for parallel agents. Doesn't depend on the app                                 |

## Email

Everything goes through `sendEmail` in `src/worker/email.ts`, which stores the message in the `outbox` table. Without a provider messages wait there, the app says so where it matters, and nobody is asked to confirm their address. Messages whose link has expired are never sent.

"Go live" says how to set a provider up.

An address counts as confirmed when `users.confirmed_email` equals `users.email`: the person used a link that was sent there, while signed in to that account, or reset their password with one.

## Billing

Billing is off, and says so, until Stripe's keys are set. Plans, prices and limits are in `src/shared/plans.ts`, and the prices there are first guesses. The app makes the products, prices and portal settings in Stripe from that file, so there is nothing to set up by hand there.

- **Try it without Stripe.** Put the lines below in `.dev.vars`, and run `node test/stripe/server.ts` next to `pnpm dev`. It stands in for Stripe, with pages to pay, cancel and make a payment fail.

  ```
  STRIPE_SECRET_KEY=sk_test_fake
  STRIPE_WEBHOOK_SECRET=whsec_fake
  STRIPE_API_URL=http://localhost:5390
  ```

- **With a Stripe account.** Set `STRIPE_SECRET_KEY` to its test key. In Stripe, add a webhook to `https://YOUR-ADDRESS/api/stripe/webhook` with the events listed in `src/worker/routes/stripe.ts`, and set `STRIPE_WEBHOOK_SECRET` to its signing secret. On a deployed Worker, set both with `npx cf workers secrets update`.
- **Real money.** With a live key the app refuses to start, unless `STRIPE_ALLOW_LIVE` is `yes`. Customers from test mode don't exist in live mode, so before you switch, take away the plans that were only paid for in test mode: `DELETE FROM subscriptions` and `DELETE FROM billing_customers`.

## Go live

You need a Cloudflare account and `npx cf auth login`. If the repository is connected to Cloudflare, every push to `main` deploys, so finish steps 1 to 3 before you push.

1. **Create the database**: `npx cf d1 create --name app`. The id isn't a secret. Put it in `cloudflare.config.ts` and in `db:local` in `package.json`, in place of the made-up one. It is `DATABASE_ID` below.
2. **Delete the old game's storage.** The live Worker still has the two Durable Object classes of the party game that was here before (its code is in the git history, up to `628add5`). A deploy is refused until the app says what happens to them. This erases their data for good. In `cloudflare.config.ts`, add two lines to `exports`, and take them out again after the first deploy. Leave `Gate` as it is.

   ```ts
   exports: {
   	Gate: exports.durableObject({ storage: "sqlite" }),
   	Room: exports.durableObject({ state: "deleted" }),
   	Directory: exports.durableObject({ state: "deleted" }),
   },
   ```

3. **Create the tables**: `npx cf d1 migrations apply DATABASE_ID`. Do this before every deploy that has a new file in `migrations/`. It skips the ones already applied.
4. **Deploy**: `pnpm run deploy`. Add `--dry-run` to see what would go out.
5. **Get into the business owner's page**, as described below.
6. **Turn on billing**, as described above, with Stripe's test key first.
7. **Replace the first drafts**: the name and web address in `src/shared/product.ts`, the public pages' words in `src/web/content.ts`, and the plans and prices in `src/shared/plans.ts`. The terms and privacy pages need a lawyer's text. Search engines get a sitemap once the web address is set.

What doesn't work until you set it up:

| Without        | What happens                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Email          | Messages wait in the outbox. People can't reset a password by themselves; an admin can pass on the link from the outbox |
| Stripe's keys  | Billing pages say that billing isn't set up. Everything else works                                                      |
| `ADMIN_EMAILS` | Nobody can open `/admin`                                                                                                |
| A paid plan    | See below                                                                                                               |

### Email

Cloudflare sends the email once you have a domain that uses Cloudflare's DNS:

1. In the Cloudflare dashboard, open **Compute > Email Service > Email Sending**, choose **Onboard Domain** and pick the domain.
2. Add these under `env` in `cloudflare.config.ts`, with an address at that domain, and deploy:

   ```ts
   EMAIL: bindings.sendEmail(),
   EMAIL_FROM: bindings.text("hello@YOUR-DOMAIN"),
   ```

On the free plan, Cloudflare only sends to addresses that you verified in your account. For another provider, return its call from `mailer` in `src/worker/email.ts`.

To serve the app at the domain too, add `domains: ["app.YOUR-DOMAIN"]` under `worker`. Change Stripe's webhook address with it, and `url` in `src/shared/product.ts`.

### Cloudflare's plans

Move to Workers Paid, which starts at $5 a month, before real people sign up. The free plan allows 10 ms of computing per request, and checking a password takes about 46 ms. Cloudflare lets a few through and then answers with error 1102. The free plan also stops at 100,000 requests, 5 million database rows read and 100,000 rows written a day.

## The business owner's page

`/admin` shows numbers, people, workspaces, every email the app wrote, what people wrote on `/contact`, and a log of what admins did there. It opens for people whose address is in the `ADMIN_EMAILS` setting **and** who confirmed that address. Everyone else gets the not-found page. Typing an admin's address at sign-up isn't enough.

No email can be sent yet, so confirm your own address with the link that the app stored:

1. Set your address, with commas between several: `npx cf workers secrets update ADMIN_EMAILS --worker grumpy --type secret_text --text you@example.com`. On your machine, put `ADMIN_EMAILS=you@example.com` in `.dev.vars` and start `pnpm dev` again.
2. Sign up with that address. Then ask for a new password with "Forgot password", even if you know yours. Don't skip this: if someone else signed up with your address first, it takes the account away from them.
3. Read the link. Add `--local` for the database on your machine, while `pnpm dev` runs:

   ```sh
   npx cf d1 raw DATABASE_ID --sql "SELECT text FROM outbox WHERE to_email = 'you@example.com' AND subject = 'Reset your password' ORDER BY created_at DESC LIMIT 1"
   ```

4. Open it within the hour, choose a password and sign in. That confirms the address, and "Business admin" is in the menu.

This is safe because only someone with access to the Cloudflare account can read that table. The next admins can get their link from you: open their message under Emails. Changing your email address takes the rights away until the new one is confirmed.

Waiting messages hold working links, so an admin can get into any account while no email provider is set up. Each opened message is written to the admin log. Once a message is sent, its link is removed.

## When something goes wrong

- **Someone lost their phone and their recovery codes.** Make sure that it is them: write or call them in a way you already know, and don't trust the message that asks. Then open the person on the business owner's page and turn off their two-step sign-in. They still need their password, and we tell them by email. If it is you: `npx cf d1 raw DATABASE_ID --sql "DELETE FROM two_step WHERE user_id = (SELECT id FROM users WHERE email = 'you@example.com')"`.
- **See errors.** Every error in the API is written to the Worker's log. In the Cloudflare dashboard, open the Worker and its Observability tab, or watch live with `npx cf observability tail --worker grumpy`. Failed emails and their reasons are under Emails on the business owner's page.
- **Undo a deploy.** In the dashboard, open the Worker, then Deployments, and choose Rollback on the last version that worked. Revert the change in git as well, or the next push brings it back. A rollback doesn't undo migrations, so write them so that the version before still works: add columns first, and remove old ones in a later deploy. The first version after the party game can't be rolled back to the game.
- **Restore the database.** D1 keeps every moment of the last 30 days, or 7 on the free plan. This replaces everything written since that time, so note the time you do it, in case you want to go back:

  ```sh
  npx cf d1 time-travel restore DATABASE_ID --timestamp 2026-12-31T08:00:00Z
  ```

  Operations and the workspaces' signing keys aren't in this database but in each workspace's Durable Object, so they stay as they are. A server that was connected after that time is unknown again: add it in the app, and run `airlock enroll` on it with `--replace`. A phone paired after it has to be paired again.

  Afterwards the app has forgotten what Stripe told it since then. In Stripe's dashboard, send the webhook events from that time again. Check by hand any workspace that paid for the first time in between, because the app no longer knows its Stripe customer.
