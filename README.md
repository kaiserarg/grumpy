# App (working title: grumpy)

A SaaS app on Cloudflare: a React app and an API in one Worker, with a D1 database. The base has accounts, workspaces with roles, and invite links. The party game that was here before is in the git history, up to `628add5`.

## Run it

```sh
pnpm install
pnpm dev                 # http://localhost:5173, with a database on your machine
```

| Command      | What it does                                                                          |
| ------------ | ------------------------------------------------------------------------------------- |
| `pnpm check` | Lint, types, API tests and a build. Everything must pass to merge                     |
| `pnpm fix`   | Formats, and fixes what lint can fix                                                  |
| `pnpm e2e`   | Uses the built app in Chromium, at desktop and phone size, with a database of its own |

`pnpm e2e` needs a browser once: `pnpm exec playwright install chromium`, or set `CHROMIUM_PATH` to one you have. Add the name of a test to run only that one: `pnpm e2e -g "sign up"`.

## Where things are

| Folder                   | What's in it                                                         |
| ------------------------ | -------------------------------------------------------------------- |
| `src/worker/routes/`     | The API, one file per subject, joined in `src/worker/index.ts`       |
| `src/worker/session.ts`  | Sign-in, and the checks for workspace membership and admin rights    |
| `src/shared/schemas.ts`  | What requests look like, used by the API and the forms               |
| `src/web/pages/`         | One file per page. Routes are in `main.tsx`, the menu in `Shell.tsx` |
| `src/web/content.ts`     | The product's name and the public pages' words, all placeholders     |
| `src/web/components/ui/` | shadcn components. Add more with `npx shadcn add NAME`               |
| `migrations/`            | The database, one numbered file per change                           |
| `claudeagensh/`          | The team setup for parallel agents. Doesn't depend on the app        |

## Email

Everything goes through `sendEmail` in `src/worker/email.ts`, which stores the message in the `outbox` table. Without a provider messages wait there, the app says so where it matters, and nobody is asked to confirm their address. Messages whose link has expired are never sent.

To send with Cloudflare, once there is a domain: set the domain up for Email Sending, then add `EMAIL: bindings.sendEmail()` and `EMAIL_FROM` to `env` in `cloudflare.config.ts`. For another provider, return its function from `mailer` in the same file.

An address counts as confirmed when `users.confirmed_email` equals `users.email`: the person used a link that was sent there, while signed in to that account, or reset their password with one.

## Billing

Billing is off, and says so, until Stripe's keys are set. Plans, prices and limits are in `src/shared/plans.ts`, and the prices there are placeholders. The app makes the products, prices and portal settings in Stripe from that file, so there is nothing to set up by hand there.

- **Try it without Stripe.** Put the lines below in `.dev.vars`, and run `node test/stripe/server.ts` next to `pnpm dev`. It stands in for Stripe, with pages to pay, cancel and make a payment fail.

  ```
  STRIPE_SECRET_KEY=sk_test_fake
  STRIPE_WEBHOOK_SECRET=whsec_fake
  STRIPE_API_URL=http://localhost:5390
  ```

- **With a Stripe account.** Set `STRIPE_SECRET_KEY` to its test key. In Stripe, add a webhook to `https://YOUR-ADDRESS/api/stripe/webhook` with the events listed in `src/worker/routes/stripe.ts`, and set `STRIPE_WEBHOOK_SECRET` to its signing secret. On a deployed Worker, set both with `npx cf workers secrets update`.
- **Real money.** With a live key the app refuses to start, unless `STRIPE_ALLOW_LIVE` is `yes`. Customers from test mode don't exist in live mode: empty `billing_customers` and `subscriptions` when you switch.

## Before the first deploy

1. Create the D1 database, and put its id in `cloudflare.config.ts` and in `db:local` in `package.json`.
2. The live Worker still has the game's two Durable Object classes. Mark `Room` and `Directory` as deleted under `exports` in `cloudflare.config.ts`. This erases their data for good.
3. Apply the migrations: `npx cf d1 migrations apply DATABASE_ID`.

Every push to `main` deploys.
