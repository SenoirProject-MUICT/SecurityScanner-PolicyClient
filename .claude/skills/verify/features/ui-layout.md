# UI layout and interaction regressions

Pages, dialogs and menus stay usable on phones, tablets and laptops, with long unbroken names, and by keyboard.

## Sub-features

- No page scrolls sideways at 375, 820, 1100 or 1440px.
- Phones keep search in the top bar; the workspace and account menu is at the top of the sidebar drawer, which closes after navigating.
- The sidebar groups destinations (Library, GitHub, Workspace), marks the current page with `aria-current`, and collapses to icons with tooltips from the top bar button or ⌘/Ctrl+B.
- Dialogs fit the viewport and reopen clean.
- By keyboard: every Tab stop has a ring, filters take arrow keys, one Escape closes overlays, and focus returns to something sensible.

## How to get to it (user POV)

Open any workspace page and narrow the window, or use a policy or label with a very long name.

## Driving it with playwright-core

**Journey: `ui-regressions.mjs`.** It runs against a mock-mode client and seeds its own data, so it needs no API or Supabase:

```sh
VITE_DATA_MODE=mock pnpm --filter @policydesk/client exec vite --port 5391 --strictPort
cd .claude/skills/verify/harness && UI_URL=http://localhost:5391 node journeys/ui-regressions.mjs
```

**Journey: `ui-keyboard.mjs`** drives the same client with real key presses:

```sh
cd .claude/skills/verify/harness && UI_URL=http://localhost:5391 node journeys/ui-keyboard.mjs
```

## Gotchas

- The focus ring lives in `src/focus.css`. `autoFocus` inside a Base UI dialog stops focus returning to the trigger on close.

- The sidebar takes 15rem, so page layouts use container queries (`src/layout.css`), not viewport media queries.
- Mock mode proves nothing about the API or database.
