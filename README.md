# grumpy (working title)

A party game for 2 to 8 bad neighbors, each on their own screen. Bots fill the room to four, or the host picks how many. Four short games, a ride with someone you can't trust, and a race to the end. The host picks the place: the NYC apartment or the subway.

The rules, timers, scoring and live rooms are built. **Every screen is a plain stand-in** until the design is approved.

## Run it

```sh
npm install
npm run dev:fast          # http://localhost:5173, timers run 5x faster
npm run bots -- CODE 3    # adds 3 pretend players to your room
```

`npm run dev` uses real timers.

## Check it

| Command         | What it does                                                                          |
| --------------- | ------------------------------------------------------------------------------------- |
| `npm test`      | Rules, scoring, secrets and dropouts, then live rooms in Cloudflare's runtime         |
| `npm run check` | Types, lint and formatting                                                            |
| `npm run play`  | Real browsers play a match against `npm run dev:fast`. Needs Playwright with Chromium |

## Where things are

| Folder                    | What's in it                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `src/game/settings.ts`    | Every score, timer and switch. Start here after a playtest                                           |
| `src/game/`               | The match: rooms, seats, climbing, the hold-or-close ride, hunts, the final race. No Cloudflare code |
| `src/sets/nyc-apartment/` | The first set: its four games, jokes and question templates                                          |
| `src/sets/nyc-subway/`    | The second set, built from the "Build spec" tab of its rules doc. Not playtested                     |
| `src/worker/`             | Cloudflare: one Durable Object per room, and one that lists public rooms                             |
| `src/client/`             | The browser. `connection.ts` stays, `screens/` gets replaced                                         |

## How it fits together

- **The room decides everything.** Browsers send actions and get back a view made for that one player. Anything secret is left out of the view, not hidden on screen, and `test/secrets.test.ts` checks that for every phase.
- **State is plain JSON**, saved after every action, so a restart or deploy in the middle of a match loses nothing.
- **Time and chance are passed in**, so tests can play whole matches in milliseconds and repeat any of them.

### Replacing a stand-in screen

`src/client/screens/index.ts` maps phase names to components. Add a finished screen under a whole game (`game:notes`) or one step (`game:notes:vote`). A screen calls `useRoom()` for its data (`s`) and `act()` to do something. Nothing outside `src/client` changes.

A character is seven small numbers. `src/client/me.ts` holds how many options the art has for each.

### Adding a set

Copy the shape of `src/sets/nyc-apartment/index.ts`, write its games to the `GameModule` agreement in `src/game/types.ts` (including `bot`, which plays the bots' seats, and judges when fewer than three people are here), and add it to `src/sets/index.ts`. The lobby lists every set there. Questions and awards that work anywhere are in `src/sets/shared.ts`. Its screens go in `src/client/screens/index.ts`.

## Going live

`npm run deploy` publishes to `grumpy.grumpygame.workers.dev`. It needs a Cloudflare sign-in (`npx cf auth login`), or the repository connected under Workers & Pages in the Cloudflare dashboard with:

- Build command: leave it empty
- Deploy command: `npx cf deploy`

## Not decided yet

- Name and domain (`siteName` in `settings.ts`, `name` in `cloudflare.config.ts`)
- Public rooms at launch (`features.publicRooms`)
- How strict the word filter is with friends (`wordFilter`). Private rooms block slurs only, public rooms block swearing too
- Sound, phones and ads aren't built
