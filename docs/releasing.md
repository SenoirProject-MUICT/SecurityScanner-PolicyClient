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

4. The [Release workflow](../.github/workflows/release.yml) checks that the tag matches `package.json` and is on `main`, installs, lints and builds, then publishes the release. It declares `permissions: contents: write` itself, so no repository setting has to change.
5. [Edit the description](#edit-the-description). The app shows it as-is.

## Edit the description

On GitHub open **Releases**, choose the release, click the pencil, and **Update release**. Admins read it before updating, and everyone can read it later under **What's new**. A running app picks up edits within an hour.

[`scripts/release-notes.mjs`](../scripts/release-notes.mjs) writes the first draft from commit titles, so use conventional titles (`feat:`, `fix:`, `feat!:` for a breaking change). Preview it with `node scripts/release-notes.mjs vX.Y.Z` after tagging locally.

| In the description | What the app does with it |
| --- | --- |
| The `<!-- Highlights: … -->` comment | Hidden. Replace it with a short summary for users. |
| A heading containing **Database changes** | Marks the release as changing the database. Keep it when migrations were added. |
| A heading containing **Breaking changes** | Marks the release as breaking. Add it by hand if the commits did not say so, and explain what to do. |

Markdown headings, lists, bold, italics, code and links are shown. HTML and images are not: they appear as text or as a link.

For the **first release**, `package.json` already says `0.1.0`: merge the updater into `main` and push `v0.1.0`. Copies cloned before that have no updater, so they run `git pull` once more.

## What the updater relies on

- Tags are exactly `vX.Y.Z`. Drafts and pre-releases are never offered.
- A release descends from the one before it. The updater refuses to move a copy that has commits the release does not contain.
- Migrations are only added. Never edit or delete a migration that has been released.
- `pnpm-lock.yaml` is up to date: the updater installs with a frozen lockfile.
- Never move or reuse a published tag. To fix a bad release, publish a higher version.
