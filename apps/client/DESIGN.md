---
name: Policy Desk
description: A calm, document-first workspace for writing, reviewing and approving policies.
colors:
  brand: "#3e795b"
  brand-hover: "#315e48"
  brand-soft: "#edf5ed"
  primary-button: "oklch(0.36 0.055 157)"
  focus-ring: "#78a184"
  dark-brand: "#d0d0d0"
  dark-brand-hover: "#e5e5e5"
  dark-brand-foreground: "#181818"
  dark-brand-soft: "#2a2a2a"
  dark-focus-ring: "#a3a3a3"
  canvas: "#f6f8f5"
  panel: "#ffffff"
  surface-hover: "#f1f6f0"
  surface-selected: "#e8f0e5"
  border-default: "#e8ece6"
  border-control: "#7b867c"
  text-primary: "#26332f"
  text-secondary: "#526158"
  text-muted: "#5f6b65"
  success-text: "#397653"
  info-text: "#52708f"
  warning-text: "#8a6836"
  warning-surface: "#fbf5e9"
  danger-text: "#9f4b42"
  danger-surface: "#fbf0ee"
  dark-canvas: "#111111"
  dark-panel: "#1b1b1b"
  dark-raised: "#242424"
typography:
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  xs:
    fontSize: "12px"
    lineHeight: "16px"
  sm:
    fontSize: "13px"
    lineHeight: "20px"
  md:
    fontSize: "16px"
    lineHeight: "24px"
  lg:
    fontSize: "20px"
    lineHeight: "28px"
  xl:
    fontSize: "24px"
    lineHeight: "32px"
rounded:
  item: "6px"
  control: "8px"
  surface: "12px"
---

# Design System: Policy Desk

> DRAFT generated from code (`apps/client/src/index.css`, `App.css`), the shadcn/ui components in `src/components/ui`, and the three approved design artifacts. Items marked **[DRAFT - confirm]** need the product owner. Type and radius tokens come from the `:root` block of `App.css`.

## Overview

**Creative North Star: "The Quiet Desk" [DRAFT - confirm name]**

A desk where documents lie flat and the one thing that needs you is easy to find. Surfaces are calm and nearly flat, colour is rare, and a status or a count tells you what to do next. The light theme carries a faint sage tint; the dark theme is neutral grey with no tint. It feels like a well-kept reading room, not a dashboard.

Lists read as entries: a bold title, a line with status and labels, a quiet meta line. This phone-row style is used on desktop too. Detail pages put the lifecycle and facts beside the content, which reads as a document.

**Key Characteristics:**
- Near-flat surfaces separated by hairline borders
- One restrained green brand; colour is for meaning
- Entry lists instead of data tables
- Filters and actions in sheets (side on desktop, bottom on phone)
- Skeletons shaped like the content while loading

## Colors

A sage-tinted neutral base with one green brand and a small set of soft label hues.

### Primary
- **Policy Green, light theme only** (`--brand` #3e795b, hover #315e48, soft tint #edf5ed): brand accents, active nav and quiet emphasis. Focus ring `--focus-ring` #78a184.
- **Shared Button default** uses `--primary` (`oklch(0.36 0.055 157)`, a darker green in light), not `--brand`. Use `--primary` for primary buttons.
- **Dark theme has no green brand.** `--brand` #d0d0d0, hover #e5e5e5, foreground #181818, soft #2a2a2a, focus ring #a3a3a3 (shadow `0 0 0 3px rgb(220 220 220 / 20%)`); `--primary` is `oklch(0.86 0 0)`. Never draw green primary buttons on a dark screen.

### Neutral
- **Sage Canvas** (#f6f8f5): page background. **Paper** (#ffffff): panels and cards.
- **Hairline** (#e8ece6): default borders; #7b867c for control borders that must be seen.
- **Ink** (#26332f), **Slate** (#526158), **Mute** (#5f6b65): text tiers.
- Dark theme: canvas #111, panel #1b1b1b, raised #242424.

### Status and labels
- Success #397653, info #52708f, danger #9f4b42 (surface #fbf0ee), warning/amber #8a6836 (surface #fbf5e9).
- Label hues (text/surface/border triples): sage, blue, violet, amber, rose, teal, neutral.
- Spot-illustration colours: amber #f0b445, green #5fb27f, blue #6d9de3, violet #a88bdc, rose #ec8b86.

### Named Rules
**The Amber Rule.** Amber means "a person must act". Not decoration, not "new", not general caution.
**The Meaning-Not-Mood Rule.** Colour marks status or a label. It is never used to make a block look important.

## Typography

**Font:** Inter with system fallbacks, antialiased. **[DRAFT - confirm no display face is wanted.]**

**Character:** Plain and neutral so the policy text is the voice. Hierarchy comes from weight and size, not from a second family.

### Scale (`--type-*` / `--leading-*`, use these, do not invent sizes)
- **xs** 12/16, **sm** 13/20, **base** 14/20 (body), **md** 16/24, **lg** 20/28, **xl** 24/32. Titles in entries are semibold (600), meta text is small and muted. Long titles clamp to two lines and wrap anywhere.

## Layout

App shell with a left sidebar and a content area; at 390 px the sidebar becomes a sheet. Design for 1440 and 390, light and dark. Detail pages use two zones: lifecycle and facts on the left, the document on the right. Lists must survive long names and hundreds of items. Spacing follows Tailwind's 4 px scale. **[DRAFT - confirm content max-width.]**

## Elevation & Depth

Flat by default. Depth appears only for things that float: popovers (`0 12px 30px rgb(30 51 32 / 12%)`) and bottom sheets (`0 -8px 30px rgb(30 51 32 / 12%)`). Everything else uses a hairline border.

## Shapes

Use the app radius tokens in new work: `--radius-item` 6 px (small hit areas, calendar days), `--radius-control` 8 px (inputs, triggers), `--radius-surface` 12 px (dialogs, popovers, sheets top corners). The shadcn-derived radii (`--radius` 12 px with sm 7.2, md 9.6, xl 16.8) exist for the base components only; do not pick them for new work. Bottom sheets round their top corners (about 18-20 px) with a small grab handle. Avatars and status marks are circles. Illustrations sit directly on the page, with no tile.

## Components

### Buttons
Rounded, brand-filled primary, quiet ghost and outline secondaries. One primary action per view area.

### Entries (lists)
Title (semibold, two-line clamp), one flowing meta line (status, labels, person, date), hairline divider. No zebra, no card per row.

### Sheets
Side sheet (about 400 px) on desktop, bottom sheet on phone, with an applied-filters line above the list. Footer holds Apply and Clear.

### State view (`components/state-view`)
Centred in its area: a small colourful spot illustration with no tile, border or background; a plain heading saying what is true; one sentence; one primary action and at most one link. Kinds: empty, no-results, error, not-found, no-access, done, offline.

### Loading
Skeletons in the shape of the content. If a refresh fails, keep the loaded content visible.

### Navigation
Quiet sidebar rows (about 32-36 px), selected row on a soft tinted surface, counts at the row end.

## Do's and Don'ts

### Do:
- **Do** show status, count or person in the row's meta line.
- **Do** use the shared StateView for every empty, error, not-found and no-access state.
- **Do** use existing tokens (`--brand`, `--label-*`, `--illo-*`) and both themes.
- **Do** check long names, 100+ items, 390 px and dark.

### Don't:
- **Don't** put an icon in a bordered or tinted tile above a heading.
- **Don't** use tinted callout blocks, boxed alert panels or cards inside cards.
- **Don't** use side-stripe accents, eyebrow labels, gradient text, glows, or emoji as icons.
- **Don't** default to a plain data table for desktop lists.
- **Don't** add a permanent filter rail; use a sheet.
- **Don't** use amber for anything but "a person must act".
- **Don't** centre a spinner on a page; use a skeleton.
- **Don't** write "Oops" or use exclamation marks.
