# App updates

Workspace admins of a `pnpm start` installation see "Update available: vX → vY", read the release notes and update from the app. A failed update puts the previous version and database back. `pnpm update-app` does the same from a terminal.

## Sub-features

- Version in the sidebar footer and Account settings → About, with "What's new" release notes (every member).
- Admin badge, one-time notice and a changelog of every newer release before confirming; refusal with manual steps (local changes, not a git clone, `--lan`, hosted database, non-local requests).
- Progress screen across the restart; rollback after a failed install, migration or start.

## How to get to it (user POV)

Sign in as an admin of any workspace on an installation that is behind the latest release. A notice appears once per release and the sidebar version carries a dot; either opens the changelog, then **Continue** and **Update**.

## Driving it with playwright-core

It needs its own installation, because it rewrites the checkout and restarts the app. The `up.sh` stack cannot show it (`pnpm start` is what enables updates).

```sh
cd .claude/skills/verify/harness
node update-sim.mjs up            # bare "remote" with releases, installed v0.1.0 clone, fake release API
node update-sim.mjs latest v0.4.0
(cd "$TMPDIR/policydesk-update-sim/app" && pnpm start)   # keep running in another shell
node journeys/app-update.mjs      # **Journey (verified)**: refusals, failed migration, failed start, success
node update-sim.mjs down
```

The releases are: v0.2.0 good, v0.3.0 failing install, v0.4.0 failing migration, v0.5.0 does not start. For terminal cases run `pnpm update-app [--version vX]` inside the installation.

## Gotchas

- The simulation has its own Supabase project (`pd-updatesim`, ports 593xx), web `:5812`, API `:8812`. It is built from the working tree, so rebuild it after changing the updater.
- The API caches the latest release for an hour; `update-sim.mjs latest` is seen after the app restarts.
- Select progress steps with `exact: true`: the log repeats their names.
