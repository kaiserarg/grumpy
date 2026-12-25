# How Roundhouse looks

A quiet work tool, built from [shadcn/ui](https://ui.shadcn.com). It is open all day beside an editor, so it is dense, grey and calm, and the only thing that stands out is what is going on: something runs, something waits for you, something broke. It should look like a tool that a careful person drew, never like a template.

## The ideas

1. **Color is news.** Text, borders, buttons and selection are grey and ink. Blue (`running`) means working now, amber (`attention`) waits for a person, green (`done`) went well, red (`failed`, `destructive`) went wrong or deletes. Nothing else is colored except links in written text and the series of a chart. Color never carries meaning on its own: a state is an icon and a word (`Lamp`).
2. **One frame.** The sidebar goes everywhere: pages, projects, conversations, the mode and the limit that is closest. Every page starts with the same bar (`Bar`, which `Page` uses): its name, and what can be done with all of it. There is no second title under it, and no page draws a navigation of its own except the sections of Settings.
3. **The answer first.** What the page is for is at the top at full size. Explanations are one muted line, or in a dialog. Numbers have their unit, and are right-aligned in tables.
4. **Lines before boxes.** Regions are set apart by space or a thin line. A bordered card is for a thing that can be moved, opened or removed on its own (a task, an engine, a limit). Never a card in a card, and never a page that is a grid of cards because there was room.

## Rules

- **Parts**: shadcn components are in `src/web/components/ui`, copied in as shadcn does, with its React Aria base (style `aria-nova`), because drag and drop, the keyboard and screen readers were tested with that. What the app puts together from them is in `src/web/ui`: `Button`, `IconButton`, `Field`, `Select`, `Menu`, `Choice`, `Tabs`, `Switch`, `Dialog`, `Lamp`, `Meter`, `Page`, `Section`, `Empty`, `Problem`, `say`. Look there first, then in `components/ui`, and only then write something new. `pnpm dlx shadcn add NAME` gets another component; it writes to `./@/components/ui`, so move the file.
- **Styling** is Tailwind classes where the element is. A CSS file only for what can't have classes: written text (`chat/prose.css`), and drawings with hundreds of parts. `cn()` joins classes. Colors only by the names in `styles.css` (`text-muted-foreground`, `bg-muted`, `border-attention/50`), never a hex value or a Tailwind palette color.
- **Type**: IBM Plex Sans, 14px (`text-sm` is set on the page). A page's name is 15px semibold, a section's 14px semibold, written text 15px. Weights 400, 500, 600. Small notes `text-xs`, nothing under 11px. JetBrains Mono for code, commands, paths and commit ids only.
- **Shape**: `rounded-lg` for controls and cards, `rounded-xl` for dialogs and the message box. Shadows only on what floats, and a hair (`shadow-xs`) on cards that can be picked up.
- **Space**: `Page` sets the gutters. 36px between sections, 12px between a section's title and what is in it.
- **Icons**: Lucide, 16px, in the sidebar, on controls known by their icon, and in a `Lamp`. No icon beside every label. No emoji.
- **Motion** only to show that something moved, opened or arrived, 100 to 200 ms. Only the lamp of running work goes on. Off under `prefers-reduced-motion`.
- **Narrow**: works from 390px. Tables with `stacks` become a few lines per row. Regions that depend on the room they have, not on the screen, use `@container`. Fingers get 40px (`pointer-coarse:`), which the shared parts do by themselves.

## Never

Gradients, glows, glass, badges in pastel, colored left borders, centered hero text, sparkle icons, "AI-powered", exclamation marks, skeletons that shimmer, three equal feature boxes, a big number in a box with a small label and nothing to compare it to.

## Words

Plain English, sentence case. Say what happened and what to do: "Ollama isn't running. Start it, then try again." Buttons say what they do: "Add key", not "Submit". Everything has an empty state that says what goes there and has the one button that puts it there. Railway words are never needed to use the app.

## How a page is built

- `src/web/pages/NAME.tsx`, its parts in `src/web/pages/NAME/`. One line in `routes.tsx`.
- Data: `useLive(key, topics, fetcher)` in `lib/data.ts` reads it and reads it again when the server says it changed. Calls go through the typed client `api`, so a renamed field fails the type check.
- Every page has loading, empty, error and full states, works at 390px and 1440px wide, in light and dark, and by keyboard.
- Browser tests find things by role and name, as people do. Where that isn't possible, the element gets a `data-slot`.
