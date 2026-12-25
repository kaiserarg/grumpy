# How Roundhouse looks

Swiss railway information design. A platform sign, a timetable and a signal box: built to be read at a glance by someone in a hurry, for forty years. It should look like a tool that a careful person drew, never like a template.

## The four ideas

1. **The line.** Navigation is a route line with stations. Things that happen in order (a build, a landing, a run, a chain of premises in memory) are drawn as stops on a line. A line is always 3px with 11px stops. Don't use it for things that aren't in order.
2. **The timetable.** Lists are tables with strong columns, thin rules and tabular figures. Not grids of cards. Numbers align right, the unit sits in the heading, and the thing you scan for is the boldest thing in its row.
3. **The signal.** State is a lamp: a shape and a color, always with a word. Green disc: going. Yellow triangle: look at this. Red square: stopped. Hollow ring: idle. Blue disc: working now. Color never carries meaning on its own.
4. **The enamel sign.** One solid field of blue per screen: the navigation. Everything else is ink on white (or light on near-black at night). Yellow is for one thing a screen that needs the person now.

## Rules

- **Type**: Archivo only, with its width axis. Page titles 34px, weight 640, width 100. Table heads and station names are 13px, weight 600, _not_ uppercase and not letter-spaced. Dense figures use `font-stretch: 85%`. JetBrains Mono only for code, commands and commit ids.
- **Size**: body 15px / 1.5. Nothing under 12.5px.
- **Shape**: corners 3px for controls, 0 for regions. Regions are separated by a rule or by space, not by a box with a shadow. Only things that float (menus, dialogs) have a shadow.
- **Space**: multiples of 4. Page gutter 40px, 16px on a phone. Fill the width: tables and boards run to the edges of the content area.
- **Color** comes from the variables in `base.css`. Never a hex value in a page's CSS.
- **Motion**: only to show something moved or arrived: 120 to 200ms, `var(--ease)`. No looping decoration, except the lamp of work that is running. Off under `prefers-reduced-motion`.
- **Icons**: Phosphor, regular weight, 18px, only on controls people know by icon (stop, copy, close). No icon beside every label. No emoji.

## Never

Gradients, glows, glass, pill badges in pastel, cards inside cards, colored left borders, centered hero text, sparkle icons, "AI-powered", exclamation marks, skeletons that shimmer, rounded-2xl anything, three equal feature boxes.

## Words

Plain English, sentence case. Say what happened and what to do: "Ollama isn't running. Start it, then try again." Buttons say what they do: "Add key", not "Submit". Everything has an empty state that says what goes there and has the one button that puts it there. "Turntable", "stall" and other railway words are never needed to use the app.

## How a page is built

- `src/web/pages/NAME.tsx` and `NAME.css`, class names starting with the page's name. One line in `routes.tsx`.
- Behavior comes from React Aria Components through `src/web/ui`. If something is missing there, add it there.
- Data: `useLive(key, topics, fetcher)` in `lib/data.ts` reads it and reads it again when the server says it changed. Calls go through the typed client `api`, so a renamed field fails the type check.
- Every page has loading, empty, error and full states, works at 390px and 1440px wide, in light and dark, and by keyboard.
