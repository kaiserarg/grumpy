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

## Before the first deploy

1. Create the D1 database, and put its id in `cloudflare.config.ts` and in `db:local` in `package.json`.
2. The live Worker still has the game's two Durable Object classes. Mark `Room` and `Directory` as deleted under `exports` in `cloudflare.config.ts`. This erases their data for good.
3. Apply the migrations: `npx cf d1 migrations apply DATABASE_ID`.

Every push to `main` deploys.
