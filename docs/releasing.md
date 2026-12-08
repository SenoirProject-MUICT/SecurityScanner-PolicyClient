# Releasing

Installations update to the latest **published GitHub release**, never to `main`. Merging to `main` changes nothing for people who already run the app until you publish a release.

## Cut a release

1. On a branch, set `version` in the root [`package.json`](../package.json) to the new `X.Y.Z`. It is the only place the app version lives: the API and the web client both read it (the version in `apps/backend/pyproject.toml` is unused packaging metadata).
2. Open a pull request and merge it into `main`.
3. Tag the merged commit and push the tag:

   ```sh
   git switch main && git pull
   git tag v0.2.0          # must match package.json, with a leading "v"
   git push origin v0.2.0
   ```

4. The [Release workflow](../.github/workflows/release.yml) checks that the tag matches `package.json` and is on `main`, installs, lints and builds, then publishes the release with generated notes. If the release adds migrations, the notes start with **Database changes** and list them.
5. Read the notes on GitHub and edit them if needed. Admins see them inside the app.

For the **first release**, `package.json` already says `0.1.0`: merge the updater into `main` and push `v0.1.0`. Copies cloned before that have no updater, so they run `git pull` once more.

## What the updater relies on

- Tags are exactly `vX.Y.Z`. Drafts and pre-releases are never offered.
- A release descends from the one before it. The updater refuses to move a copy that has commits the release does not contain.
- Migrations are only added. Never edit or delete a migration that has been released.
- `pnpm-lock.yaml` is up to date: the updater installs with a frozen lockfile.
- Never move or reuse a published tag. To fix a bad release, publish a higher version.
