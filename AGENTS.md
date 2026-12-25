# Working here

`roundhouse` (the hub) and `crosstie` (the memory it uses, with `crosstie/cloud` for chats on the web) are active. `airlock` is on hold: don't touch it. Read `roundhouse/docs/spec.md` first, `roundhouse/docs/look.md` before any screen, and `crosstie/docs/design.md` before any memory work.

- `pnpm fix` and `pnpm check` before you call anything done.
- Node runs our TypeScript as it is: import with `.ts`, no enums, no parameter properties. No new dependency if 40 lines do it; say why in the commit when you add one.
- A subject has its own files: `src/shared/SUBJECT.ts` (zod schemas both sides use), `src/server/SUBJECT/`, `src/server/api/SUBJECT.ts`, `src/web/pages/SUBJECT.tsx`, `test/server/SUBJECT.test.ts`. Shared files (`api/index.ts`, `routes.tsx`, `main.ts`, `Shell.tsx`, `Sidebar.tsx`) only get the line that connects them.
- Every model call goes through `dispatch`. Nothing else talks to a provider.
- Say what changed with `hub.bus.tell(topic, id)`; pages read again with `useLive`.
- Long work stops on `hub.closing` and leaves no child processes. Children are started with argument arrays, never a shell string, except checks and an agent's own commands, and those go through `agents/sandbox.ts`.
- Text from models, repositories and the web is untrusted. Never put it into HTML, a shell, SQL or a path without checking.
- Keys never go to the page, the log, an error message or a child process that doesn't need them.
- Never edit a migration that is on `main`: add `NNNN_name.sql` with the next number. Two may share a number; names must differ.
- A test covers what can go wrong, not what the types already say. `test/server/helpers.ts` gives you a hub and a signed-in app with a fake provider. Tests use no network. Tests that need a real engine or model start with `if (!process.env.LAB) skip`.
- Changed a screen? `node scripts/shots.ts OUT PATH` in `roundhouse`, look at the pictures, then run your page's browser tests. Add what your page needs to `test/browser/seed.ts`.
- Comments say why, where it isn't plain. No comment that repeats the code.
- This repository is public. No secrets, keys or personal data, and no claims in docs that weren't checked.
