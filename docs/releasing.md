# Releasing

Installations update to the latest **published GitHub release**, never to `main`. Merging to `main` changes nothing for people who already run the app until you publish a release.

## How Zentra gets its version

The release tag sets the version. Code on `v1.4.0` shows `v1.4.0`. A development copy that contains that release shows its commit and the release it is based on. A copy without Git or release tags shows `dev`.

For packaged builds, give the client build `POLICYDESK_APP_VERSION` and set the same value for the API or put it in a `VERSION` file at the project root.

## The first tag-based release

Use the current [Release workflow](../.github/workflows/release.yml) for `v0.2.0`. Tag the merged commit on `main` and push the tag. This workflow still checks the root `package.json`, which is set to `0.2.0` for this transition.

Older updaters also check that number. A copy that skips this release needs to run `pnpm update-app --version v0.2.0` once or update with `git pull`. Include this note in the first three release descriptions.

## After the release workflow changes

1. Open **Releases** on GitHub and draft a new release.
2. Choose a new tag such as `v1.4.0`. Choose **Create new tag on publish** and target `main`.
3. Generate the release notes and edit them. Start with two or three sentences for users.
4. Mark it as a pre-release and publish.
5. When GitHub asks, open the workflow run and choose **Review deployments**, then **Approve and deploy**.

Once the workflow clears the pre-release mark, Zentra offers the update within an hour. **Check now** refreshes the list immediately.

## Edit the description

On GitHub open **Releases**, choose the release, click the pencil, and **Update release**. Admins read it before updating, and everyone can read it later under **What's new**. A running app picks up edits within an hour.

[`scripts/release-notes.mjs`](../scripts/release-notes.mjs) writes the first draft from commit titles, so use conventional titles (`feat:`, `fix:`, `feat!:` for a breaking change). Preview it with `node scripts/release-notes.mjs vX.Y.Z` after tagging locally.

| In the description | What the app does with it |
| --- | --- |
| The `<!-- Highlights: … -->` comment | Hidden. Replace it with a short summary for users. |
| A heading containing **Database changes** | Marks the release as changing the database. Keep it when migrations were added. |
| A heading containing **Breaking changes** | Marks the release as breaking. Add it by hand if the commits did not say so, and explain what to do. |

Markdown headings, lists, bold, italics, code and links are shown. HTML and images are not: they appear as text or as a link.

## What the updater relies on

- Tags are exactly `vX.Y.Z`. Drafts and pre-releases are never offered.
- A release descends from the one before it. The updater refuses to move a copy that has commits the release does not contain.
- Migrations are only added. Never edit or delete a migration that has been released.
- `pnpm-lock.yaml` is up to date: the updater installs with a frozen lockfile.
- Never move or reuse a published tag. To fix a bad release, publish a higher version.
