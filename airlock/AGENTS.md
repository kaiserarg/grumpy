# Working on this app

What the product is and how its parts fit: `docs/gate.md`. Read it before touching `src/gate`, `src/worker/gate` or `connector`.

- Run `pnpm fix` and `pnpm check` before you call anything done.
- Every query for workspace data filters by `c.var.workspaceId`, which `inWorkspace` has checked. Never trust an id from the request without it. Every new route has a test that a stranger gets 404.
- Changes that need admin rights use `adminOnly`, and have a test that a member gets 403.
- A new route gets a line in `test/worker/access.test.ts`, which says who may use it and tries everyone else.
- Anything guessable (a password, a code) goes through `countTry` in `src/worker/limit.ts`. A table with an expiry gets a line in `src/worker/cleanup.ts`.
- The page may only load our own scripts, images and fonts: `public/_headers`. No inline scripts.
- Check request bodies with `body(c, schema)`, with the schema in `src/shared/`.
- A new subject gets its own files: `src/shared/SUBJECT.ts`, `src/worker/routes/SUBJECT.ts`, `src/web/pages/Subject.tsx`, `test/worker/SUBJECT.test.ts`. Shared files (`index.ts`, `main.tsx`, `Shell.tsx`) only get the line that connects them.
- Changed a screen? Run `pnpm e2e`. It also fails on accessibility problems, on pages wider than a phone, and on console errors. Settings pages are found through the menu; other new pages need a line in `test/browser/pages.spec.ts`.
- What a table keeps about a person goes when they delete their account: `src/worker/forget.ts`.
- Never edit a migration that is on `main`. Add the next number.
- A settings page is one line in `src/web/settings.tsx`, and its content goes in `SettingsPage`.
- Screens use shadcn components from `src/web/components/ui` and the pieces in `src/web/components/app.tsx`, with theme colors (`text-muted-foreground`), not fixed ones. Don't edit `components/ui`. Every list has a loading, an empty and an error state, and works at phone width.
- Routes in `main.tsx` load their page with `page(() => import(...), "Name")`, so each is its own download. Pages set the tab's name with `Page`, `Narrow` or `useTitle`.
- Words on public pages, and the product's name, come from `src/web/content.ts`.
- This repository is public. No secrets, keys or personal data.
