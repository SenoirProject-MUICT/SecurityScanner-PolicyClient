# Releasing

Installations update to the latest **published GitHub release**, never to `main`. Merging to `main` changes nothing for people who already run the app until you publish a release.

## The version comes from the tag

The release tag sets the version. Code on `v1.4.0` shows `v1.4.0`; a development copy that contains that release shows its commit and the release it is based on. `package.json` is not read for the version.

The tag must look like `vX.Y.Z` and must be higher than every finished (not pre-release, not draft) release.

## Publish a release

1. On GitHub open **Releases** and choose **Draft a new release**.
2. Choose a tag: type `v1.4.0`, choose **Create new tag on publish**, and target `main`.
3. Press **Generate release notes**, then edit them. Start with two or three sentences for users. Groups come from [`.github/release.yml`](../.github/release.yml).
4. Tick **Set as a pre-release**. **This is mandatory**: until the workflow attaches `release.json` and its signature, a release without the pre-release mark can be offered to older installations that do not check for those files. If you forget, the workflow marks it a pre-release first, but a short window exists until `prepare` starts.
5. Choose **Publish release**.
6. Open the workflow run. When GitHub shows **Review deployments**, choose the `release` environment and **Approve and deploy**.

Pushing a tag by itself does nothing. Only publishing a release starts the workflow.

Once the workflow finishes, the release loses its pre-release mark and Zentra installations offer it. They check the release list every hour, or at once with **Check now**.

## What the release workflow does

[`release.yml`](../.github/workflows/release.yml) starts on `release: types: [published]`, runs on the tag commit, and works through five jobs. One release runs at a time; a second waits.

| Job | Work | Rights | If it fails |
| --- | --- | --- | --- |
| **prepare** | Mark the release as a pre-release first. Check the tag is `vX.Y.Z`, higher than every finished release, on `main`, that CI passed for that commit, and that no released migration was edited or deleted. Check the licence and notice files of the copied images. If migrations were added and the notes have no "Database changes" heading, add it. | Edit releases, read Actions | Stays a pre-release. The run says what to fix |
| **build** | Build `web`, `api`, `migrate` and `tools` for x86 on an x86 runner and ARM on an ARM runner, with the version tag given to every build | Write packages | Stays a pre-release |
| **images** | Join both processors under the version tag, copy the pinned Supabase and Caddy images unchanged to `ghcr.io`, and record every image digest | Write packages | Stays a pre-release |
| **test** | Check the release files and run the tools, packaging and release script tests with exactly the built image digests. Install, update, failed update and restore tests join this job as those changes land | Read | Stays a pre-release |
| **release** | **Waits for environment approval.** Build `release.json`, `install.sh` and `install.ps1`, sign `release.json` with cosign and GitHub's workflow identity, attach both installers, the release files, `release.json` and `release.json.sigstore.json`, remove the pre-release mark, set **Latest** when this is the highest version, and post the Discord message | Edit releases, sign, read packages | Stays a pre-release. Run the job again |

Notes:

- Only **release** removes the pre-release mark, after every file is attached. Run **release** again after a failure outside our code.
- Changes made with the workflow's own token do not start workflows again, so the workflow never loops.
- Copied images keep their licence and notice files in [`deploy/licenses`](../deploy/licenses). When a pinned image changes, review its licence and update [`deploy/licenses/manifest.json`](../deploy/licenses/manifest.json) and [`deploy/licenses/NOTICE.txt`](../deploy/licenses/NOTICE.txt); `node scripts/release/licenses.mjs` and the packaging check fail until they match.
- A failed run can be run again for the same tag when the cause was outside our code. If code must change, publish a higher version. Never move or reuse a tag.

### The short moment without a mark

If the pre-release box was not ticked, the release briefly looks finished until **prepare** starts. New installations and the current update helper ignore a release until both `release.json` and its signature are attached: the API's release list only includes releases with both files, and `scripts/update.mjs` checks discovery and preflight again. **Older installations do not have that check**, so ticking the pre-release box is mandatory; the workflow's automatic mark only limits the window.

- The release job attaches both installers before the release becomes eligible for `releases/latest/download/`. macOS and Windows support starts with the next release after v1.0.0.
- A release that is already finished with its signed files is never reprocessed: re-running the workflow for it fails before changing its status, because a higher version may already exist.

## Signing and protections

`release.json` lists the exact fingerprint of every image, the Compose files, the migrations, the Postgres version and the oldest version that can update directly (`minimumFrom`, default `0.0.0`; set the repository variable `ZENTRA_MINIMUM_FROM` to demand a stop in between). It is signed with [cosign](https://docs.sigstore.dev/cosign/verifying/verify/) and GitHub's own identity for this workflow, so there is no key to lose. A server accepts it only from this repository, from `release.yml`, for that tag. Both installers pin the same `tools` image digest. That image checks the release identity and signature and verifies signed file checksums before starting the stack.

Instead of a locked release, three protections apply:

1. **Tag rule for `v*`**: only the people from question 3 of the plan can create tags, and nobody can move or delete them.
2. **`release` environment** with required reviewers. Do not turn on "prevent self-review" while one person releases.
3. **Daily check**: [`release-files-check.yml`](../.github/workflows/release-files-check.yml) runs `scripts/release/check-releases.mjs`. It verifies each finished release's signature, its files against the signed fingerprints, its migrations and both installers against the templates from the release tag, and raises a Discord alarm in the `DISCORD_WEBHOOK_URL` channel when something differs. Pre-releases still waiting for approval or left by a failed build are skipped.

Renaming the repository makes old servers refuse new releases because its name is part of the signature check. A bridge release is needed first.

## One-time setup by an owner

Do these once, before the first company release:

1. In the organization settings, allow public packages. After the first run, set each new package to **Public** (new packages start private, and making a package public cannot be undone).
2. Add the tag rule for `v*`: the release team can create tags; nobody can update or delete them.
3. Create the `release` environment under **Settings → Environments** and add the required reviewers. Leave "prevent self-review" off while one person releases.
4. Optionally set the repository variable `ZENTRA_MINIMUM_FROM` when a release needs a stop on the way; leave it unset for `0.0.0`.
5. The Discord messages use the existing `DISCORD_WEBHOOK_URL` repository secret. Without it, no message is sent.

## Dry run and local checks

Exercise the release pipeline end to end without signing or publishing:

```sh
node scripts/release/dry-run.mjs --tag v1.4.0 --out /tmp/zentra-release-dry-run
```

It checks the tag format, version order, commit, licences and notices, builds `release.json`, renders both installers, adds the Database changes heading to the notes, and verifies the result with the same parser and file checks the `tools` image uses. Add `--images images.json` to use real image digests, `--releases releases.json` for the published release list, and `--no-branch-check` outside a checkout of `main`.

Other helpers:

| Command | What it does |
| --- | --- |
| `node scripts/release/tag.mjs v1.4.0` | Check the tag format and print its version |
| `node scripts/release/order.mjs v1.4.0 --releases releases.json` | Check it is higher than every finished release |
| `node scripts/release/migrations.mjs --previous v1.3.0 --current HEAD` | List added migrations and fail if a released migration was edited or deleted |
| `node scripts/release/licenses.mjs` | Check licence and notice files for copied images |
| `node scripts/release/manifest.mjs --tag v1.4.0 --commit <sha> --images images.json --out release.json` | Build `release.json` |
| `node scripts/release/install-script.mjs --version 1.4.0 --tools <image> --out install.sh` | Render `install.sh` for a release |
| `node scripts/release/install-script.mjs --version 1.4.0 --tools <image> --template deploy/install.ps1 --out install.ps1` | Render the Windows installer |
| `node scripts/release-notes.mjs v1.4.0` | Print the Database changes section for added migrations |
| `node scripts/release-notes.mjs v1.4.0 --notes notes.md --write` | Add the Database changes heading to a notes file when missing |
| `node scripts/release/check-releases.mjs` | Daily check of every published release |
| `pnpm test:scripts` | The `node --test` tests for the release scripts |

### Editing the description

On GitHub open **Releases**, choose the release, click the pencil and **Update release**. Admins read it before updating, and everyone can read it later under **What's new**. A running app picks up edits within an hour.

| In the description | What the app does with it |
| --- | --- |
| The `<!-- Highlights: … -->` comment | Hidden. Replace it with a short summary for users. |
| A heading containing **Database changes** | Marks the release as changing the database. Keep it when migrations were added; the workflow adds it when missing. |
| A heading containing **Breaking changes** | Marks the release as breaking. Add it by hand and explain what to do. |

Use conventional pull request titles (`feat:`, `fix:`, `feat!:` for a breaking change) so GitHub's generated notes and the break markings are right. Markdown headings, lists, bold, italics, code and links are shown. HTML and images are not: they appear as text or as a link.

## What the updater relies on

- Tags are exactly `vX.Y.Z`. Drafts and pre-releases are never offered, and neither is a release whose `release.json` and signature are not both attached yet.
- A release descends from the one before it. The updater refuses to move a copy that has commits the release does not contain.
- Migrations are only added. Never edit or delete a migration that has been released.
- `pnpm-lock.yaml` is up to date: the updater installs with a frozen lockfile.
- Never move or reuse a published tag. To fix a bad release, publish a higher version.
