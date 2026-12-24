# Code review (GitHub repositories)

The app calls this **Code review**; routes, API names and journey files still say `repositories`.

Admins connect a GitHub App installation to the workspace. Policy Desk mirrors the installation's repositories and their open pull requests (with changed files and patches), keeps them current through webhooks and scheduled reconciliation, and lets members browse imported review requests.

## Sub-features

- `repo-connect` covers **Connect GitHub** and the way back: a first install returns with `?github=confirm`, which the web app finishes for the signed-in user who started it (anyone else is refused), showing the **GitHub connected** toast; an installation the workspace already has returns with `?github=connected`; an app that is already installed returns with `?github=choose` and the **Choose a GitHub account** card; a failure returns with `?github=error&reason=<code>` and an inline alert.
- `repo-sync` is **Sync now**, and the `reconcile_repositories` job. The button beside the filter (`Synced … ago`, `Syncing …`, or `GitHub` while there is a problem) opens the menu holding **Sync now**, **Manage access on GitHub** and **GitHub settings** (with several accounts, it lists each one and syncs them all). A suspended, failed or out-of-date connection also shows a `Sync problem` status with its own retry button, and dates the counts “as of”. The out-of-date limit is `OUT_OF_DATE_AFTER_MS` in `apps/client/src/libs/repositories/sync-health.ts`.
- `repo-link` is **Add repositories** → the `Choose repositories` dialog. Unlinking deletes that repository's imported pull requests.
- `repo-disconnect` is **Disconnect…** on the account’s line in Workspace settings → Integrations → `Disconnect GitHub?`, which keeps scans, reviews and scanner settings read-only until the account is connected again, and deletes the imported pull requests.
- `repo-browse` opens a repository and then a review request's changed files.
- `pr-checks` is the check list and merge status on a review request.
- `pr-actions` is **Authorize GitHub**, then **Merge…**, **Close pull request**, and **Reopen pull request**. Never drive these against real GitHub without a throwaway repository the user set up for it.
- `repo-setup` is the owner's in-app GitHub App creation (App-manifest flow); API only for now, see `journeys/github-app-connect.mjs`.

## How to get to it (user POV)

- Sidebar **GitHub** → **Code review** (`/<workspaceId>/repositories`).
- A repository row (open pull request count and name; no badge while it is in step) → `/<workspaceId>/repositories/<repositoryId>` → a pull request → `/<workspaceId>/repositories/<repositoryId>/<requestId>`.

## Driving it with playwright-core

Journeys, all against the local stack:

| Journey | Stack | Covers |
| --- | --- | --- |
| `journeys/repositories.mjs` | default (`VERIFY_GITHUB=fake`) | connect, import, browse, signed webhooks, sync, link, reconcile job, member view, reconnect, every failed return, suspend and uninstall |
| `journeys/pull-request-actions.mjs` | default | checks, live updates, authorization, merge, close, reopen, every blocked reason, missing permissions, check webhooks, token refresh |
| `journeys/github-app-connect.mjs` | `VERIFY_GITHUB=manifest` | the in-app App-manifest flow: start, create on the fake, callback, stored App authenticates, replay and stranger refused |
| `journeys/repositories-unconfigured.mjs` | `VERIFY_GITHUB=off` | a server with no GitHub App |

`harness/fake-github.mjs` stands in for GitHub. Change its state from a journey with `POST $VERIFY_GITHUB_URL/_control/{reset,settings,install,uninstall,installation,add-repository,open-pull,pull,merge-pull,webhook,revoke-user-tokens}`.

Real GitHub: `VERIFY_GITHUB=live .claude/skills/verify/scripts/up.sh` uses the GitHub App in `apps/backend/.env` with the local database. The App's Callback URL must point at the verify API, so set `POLICYDESK_API_BASE_URL=http://127.0.0.1:8100` and `POLICYDESK_APP_BASE_URL=http://127.0.0.1:5273`, connect GitHub from the app (or create the App by hand with those addresses), and open the app at `127.0.0.1`, not `localhost`. A person approves on GitHub; don't automate that.

## Gotchas

- A pass against the fake is not proof against GitHub. Say which one you ran.
- GitHub cannot deliver webhooks to localhost. Against real GitHub, use **Sync now** or the reconcile job. For the job: `source .verify/run/api.env`, then from `apps/backend` run `PYTHONPATH=src .venv/bin/python -m policydesk_api.jobs.reconcile_repositories`.
- `.verify/run/api.env` holds local keys (and the fake's private key). `.verify/` is ignored by git; keep it that way.
