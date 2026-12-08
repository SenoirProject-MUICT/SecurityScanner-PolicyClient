# UI layout and interaction regressions

Pages, dialogs and menus stay usable on phones, tablets and laptops, with long unbroken names, and by keyboard.

## Sub-features

- No page scrolls sideways at 375, 820, 1100 or 1440px.
- Phones keep search and the account menu; the sidebar drawer closes after navigating.
- Dialogs fit the viewport and reopen clean.

## How to get to it (user POV)

Open any workspace page and narrow the window, or use a policy or label with a very long name.

## Driving it with playwright-core

**Journey: `ui-regressions.mjs`.** It runs against a mock-mode client and seeds its own data, so it needs no API or Supabase:

```sh
VITE_DATA_MODE=mock pnpm --filter @policydesk/client exec vite --port 5391 --strictPort
cd .claude/skills/verify/harness && UI_URL=http://localhost:5391 node journeys/ui-regressions.mjs
```

## Gotchas

- The sidebar takes 16rem, so page layouts use container queries (`src/layout.css`), not viewport media queries.
- Mock mode proves nothing about the API or database.
