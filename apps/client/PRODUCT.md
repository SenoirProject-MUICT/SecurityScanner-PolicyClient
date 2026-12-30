# Product

<!-- impeccable:product-schema 1 -->

> DRAFT. Facts taken from the repository are plain. Anything marked **[DRAFT - confirm]** is an inference awaiting the product owner. Numbered questions are in the PR description.

## Platform

web

## Users
Teams that write and manage written policies, and the people who review them. Roles visible in the code: workspace admins, policy authors, reviewers/approvers, and read-only members. Reviewers and authors work on desktop at a desk; phone use is mostly checking and approving, so the phone view must be complete, not a reduced one. **[DRAFT - confirm: who exactly is "the team" (company, school, open-source group), and how technical they are.]**

## Product Purpose
Policy Desk is a place for a team to write and manage its policies, with an optional approval step. A policy has a status, labels, versions and a history. The scanner work (in progress) connects GitHub repositories and checks pull requests against those policies, so a person can see a verdict and decide. Success: the team always knows which policies are current, who approved them, and what needs a human decision next.

## Positioning
Policy lifecycle and code review in one place: the same policies a team writes are the ones its pull requests are checked against. Everything runs on the team's own computer (local Supabase, FastAPI, Vite client), with no cloud account required. **[DRAFT - confirm wording and whether "self-hosted first" is a public claim.]**

## Operating Context
Local-first install (`pnpm start`) or hosted Supabase. Light and dark themes. Desktop 1440 and phone 390 are both first-class. The app can run on mock data (`VITE_DATA_MODE=mock`). Notifications, GitHub connection, API keys, workspaces and an in-app updater exist. Tested with Playwright (mock and stack projects).

## Capabilities and Constraints
Policies (draft, scheduled, published), reusable labels, version history and compare, review requests, repositories and pull requests with a pipeline view, an assistant, notifications, API keys, workspace management. The client talks only to the FastAPI backend, never to Supabase directly. Language: English UI today. **[DRAFT - confirm whether Thai UI is planned.]**

## Brand Commitments
Name: Policy Desk (the code also uses "Zentra" in places; **[DRAFT - confirm which name is current]**). Calm, green-tinted light theme with a neutral grey dark theme. Spot illustrations in five colours (amber, green, blue, violet, rose) are used for states.

## Evidence on Hand
Approved design artifacts: policies redesign (session 150), scanner phase 1 designs (177), sidebar setup and update cards (180). No customer testimonials, metrics or logos exist in the repo; none may be invented.

## Product Principles
1. **Amber means a person must act.** Never use amber for decoration, "new", or general warning.
2. **Plain language, low cognitive load.** One sentence says what is true and what happens next. No "Oops", no exclamation marks, no jargon where a common word works.
3. **Put the signal where the data lives.** A count on a tab, a word in the row's meta line, a one-line notice. Not a loud block above the content.
4. **Phone is not a smaller desktop.** Lists read as entries (name, status and labels, meta line) on both sizes; filters open in a sheet.
5. **Real structural ideas.** A redesign changes where information lives; it does not restyle the old layout.

## Accessibility & Inclusion
Light and dark parity, visible focus ring, touch targets usable at 390 px, meaning never carried by colour alone. A formal standard (for example WCAG 2.2 AA) is not recorded. **[DRAFT - confirm target.]**
