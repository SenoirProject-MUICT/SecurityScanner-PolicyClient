# Update Zentra

Zentra updates from [GitHub releases](https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases), not from `main`. The version you run is shown on the **What's new** row of the workspace menu and under **Settings → About**. **What's new** lists the notes of past releases. A copy that is not on a release shows `dev (abc1234)`.

- **In the app:** only the [Platform owner](operating.md#platform-owner-and-the-setup-code) can update. They get a notice once per release, and **What's new** says **Update available**. Either opens the notes of every release since yours, then **Continue** and **Update**. Keep the tab and the `pnpm start` terminal open; the app restarts by itself and shows the new version.
- **In a terminal:** stop Zentra with Ctrl+C, then run `pnpm update-app` and `pnpm start`. `pnpm update-app --check` only reports.

## What the updater does

It downloads that release's tag, runs `pnpm install:all` and a build, and, if the release adds migrations, backs up the local database before applying them. If any step fails, or the new version does not start, it puts the previous version and database back and says what happened. When the database backup is restored, anything saved after it was made, audit log entries included, is lost. Your `.env` files are not touched. The log is in `.update/update.log`, and the last three database backups are in `.update/backups/` (they contain your data).

It refuses, and shows the steps to do by hand, when:

- the folder has local changes (including edited ports in `config.toml`) or commits that the release does not contain;
- the folder is not a git clone (for example a downloaded ZIP), or is a shallow clone.

The **Update** button also needs the app to be running from `pnpm start` on this computer, with the local database: it is off with `--lan`, over the network, with a hosted Supabase, and in any other deployment. With a hosted Supabase, `pnpm update-app` updates the code and lists the migrations for you to apply.

After an update the repository is on the release tag rather than a branch. To follow `main` again: `git switch main && git pull`. If an update was interrupted (power loss, closed terminal), run `pnpm update-app --rollback`.

## Settings

| Setting in `apps/backend/.env` | Effect |
| --- | --- |
| `POLICYDESK_UPDATE_CHECK=false` | The app never asks GitHub about releases. |
| `POLICYDESK_UPDATE_REPOSITORY=owner/name` | Update from your fork's releases. Its code will run on your computer. |

The check is an unauthenticated request to the public GitHub API, cached for an hour; when GitHub cannot be reached, the notes fetched last are shown, or a link to the releases page. A private repository is not supported.

On Windows the updater is written to work the same way but has not been tested there; `pnpm update-app` from a terminal is the safer choice.
