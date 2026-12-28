# Zentra backend

The backend workspace contains two services with distinct responsibilities:

- `src/policydesk_api` is the FastAPI application. It handles authentication, policies, labels, workspace membership, and GitHub repository integration over versioned HTTP routes.
- `supabase` owns Postgres, schema migrations, Auth, and RLS policies. FastAPI is the only application service that talks to Supabase. It verifies user access tokens, uses the user's JWT for policy and label operations protected by RLS, and uses the service role for workspace membership workflows. Workspace scoped write actions also verify active membership and the required role first.

## Roles

Every workspace has exactly one **owner** (its creator; transferable through the `transfer-ownership` workspace-member action), any number of **security admins**, and any number of **reviewers**:

- **Owner** — everything, and the only role that may manage the workspace: members, join codes, invitations, role changes, the policy-review setting, the GitHub App connection, renaming and deleting the workspace, and transferring ownership. One active owner per workspace is enforced by a partial unique index, and the database trigger `enforce_workspace_owner` refuses to remove or demote an owner until ownership is transferred.
- **Security admin** — may create, edit, and delete workspace content: policies (including submit, approve, reject, publish, and status changes), labels, and acting on pull requests. Cannot manage the workspace itself.
- **Reviewer** — strictly read-only: no create, edit, delete, status change, or review decision anywhere. Invitations and join codes always create reviewers; the owner promotes people later.

The permission checks live in one place, `src/policydesk_api/core/permissions.py`: `require_reviewer_or_above` (read), `require_security_admin_or_owner` (write), `require_owner` (workspace management), and `require_github_connection_manager` (the GitHub App connection: the active owner of that workspace). `tests/integration/test_permission_matrix.py` asserts every route against every role.

## FastAPI layout

```text
src/policydesk_api/
  api/v1/          HTTP routers grouped by API version
  core/            Settings, permissions, and cross-cutting application infrastructure
  schemas/         Request and response contracts
  services/        Business workflows and orchestration
  repositories/    Data access boundaries
  integrations/    External systems such as GitHub, GitLab, and AI providers
  jobs/            Scheduled entry points such as repository reconciliation
  main.py          FastAPI app construction and middleware
```

Keep route handlers thin: validate HTTP input and delegate to a service. Policy and label services use repositories for persistence; the workspace membership service coordinates its multi-step Auth and database operations. Integrations wrap external APIs. Add feature modules as workflows are implemented rather than putting business logic in route handlers. Do not mirror Supabase tables as a second schema or move existing Postgres rules into the API without a feature requirement.

## Tests

Run these from the repository root. The first run installs the test dependencies (the `dev` group in `pyproject.toml`) into `apps/backend/.venv`.

| Command | Runs | Needs |
| --- | --- | --- |
| `pnpm test:backend:unit` | `tests/unit`, a few seconds | Python only; sockets are blocked |
| `pnpm test:backend:integration` | `tests/integration`, about a minute | Docker and `pnpm install` |
| `pnpm test:backend` | both | Docker and `pnpm install` |

Extra arguments go to pytest, for example `pnpm test:backend:unit -k policy`.

The integration tests run the real FastAPI app against Supabase, with GitHub faked in-process. The command starts a temporary project (its own `project_id`, ports 15020–15024, outside Linux's ephemeral range), applies every migration to an empty database, and removes it afterwards; your `policies-client` data is never touched. The temporary project runs the storage service too, so the image upload tests exercise real object storage. Set `PD_TEST_PORT_BASE` if those ports are taken, and `PD_TEST_WORKERS` to change the number of parallel workers (4). To reuse a stack you already run, set `VERIFY_SUPABASE_WORKDIR` to its directory; the tests refuse `policies-client`.

Without `VERIFY_SUPABASE_WORKDIR`, a bare `pytest` in `apps/backend` runs the unit tests and skips the integration tests. Neither suite reads `apps/backend/.env`. The `unit` and `integration` markers follow the folders.

A test marked `xfail(reason="BUG: …")` describes the correct behaviour of a known, unfixed bug. Fixing the bug makes the run fail until the marker is removed.

### Auth admission compatibility

`tests/integration/test_auth_admission.py` checks Auth `v2.199.0` with the pinned Supabase CLI. It starts a separate project on ports 16320–16324 (`PD_ADMISSION_PORT_BASE`) for the upgrade and enforcement checks. The normal stack keeps its current signup and seed behavior.

Who may create an account is checked inside Auth's own transaction:

- While `openRegistration` is on and `zentra_admission.settings.enforced` is false, which is every upgraded server, accounts are created as before.
- With registration off, or enforcement on, Auth can only create an account that holds a reservation, and the reservation is checked again as the account is inserted. The first owner gets one from `POST /api/v1/setup/owner-account` with the setup code, also while registration is closed. Invitations and join codes admit nobody yet.
- A stored `openRegistration` row that is missing counts as open. A setting that cannot be read refuses the account.

Adding users in the Supabase dashboard or importing them is refused while registration is off.

`enforced` stays false: open sign-up, the setup wizard, the test helpers and seeds still create accounts without a reservation, and invitations and join codes have none yet. `scripts/fresh-install.mjs` stores registration off on a new database; nothing calls it until the setup screens can open registration again.

The hourly `purge_auth_admissions` job runs even when enforcement is off. It removes expired email addresses and keeps used reservations for 24 hours after consumption.

Closed registration and enforcement block ordinary account imports and data-only restores that insert Auth users. Keep traffic closed during an offline restore, pause writers and jobs, and check the enforcement setting before reopening traffic. A database rebuilt from migrations starts with enforcement off and registration open.

## Local development

Follow [Install and run Zentra](../../docs/install.md); from the repository root it is one command:

```sh
pnpm start
```

It creates `apps/backend/.venv`, installs the API with pip, starts local Supabase, fills in missing settings, applies migrations, and runs the API and web client. You can also use `uv sync --project apps/backend` if you prefer uv (it does not read `requirements.lock`).

### Python versions

`requirements.lock` fixes the version of every Python package for `pnpm start`, updates and CI. After changing dependencies in `pyproject.toml`, rewrite it with the command below; versions already in the file stay, and `--upgrade-package <name>` moves one.

```sh
uv pip compile apps/backend/pyproject.toml --group apps/backend/pyproject.toml:dev --universal --python-version 3.12 --no-annotate --custom-compile-command "see Python versions in apps/backend/README.md" -o apps/backend/requirements.lock
```

The API is available at `http://127.0.0.1:8000`; interactive docs are at `/docs`. Configure optional settings in `apps/backend/.env` based on `.env.example`. CORS defaults to the Vite development origin.

The client only needs `VITE_API_BASE_URL`; it does not need Supabase credentials. Set `POLICYDESK_CORS_ORIGINS` to a JSON array for multiple allowed origins, for example `["http://localhost:5173","https://app.example.com"]`. Never place the service role key in the client environment.

The Platform owner saves email (SMTP) services under `/api/v1/platform/email`: several can be kept, one is in use, and switching to a service needs a successful test of it. `POST …/services/{id}/tests` (current password, revision, generation and an `Idempotency-Key` header) queues one test email to the signed-in owner's own address, and `GET …/tests/{testId}` says how it went; three an hour. Test emails are the only email sent so far. `GET /platform/email` also answers `lastSentAt` and `failing` (which saved service could not send, and a short reason code) for the service in use. Queued email is delivered by the [job runner](#scheduled-jobs), so it must be running. It connects only to public addresses, checked on every attempt, needs TLS 1.2 or later with a valid certificate before it signs in, and tries at most five times (a test once). The queue keeps addresses encrypted and drops them when an email is sent or dropped; switching or turning email off drops what was waiting. `POLICYDESK_EMAIL_DAILY_LIMIT` (250) and `POLICYDESK_EMAIL_QUEUE_LIMIT` (1000) bound it. Saving or testing a service needs `POLICYDESK_APP_BASE_URL` to be an https address or one on this computer (otherwise `409 https_required`); listing, deleting and turning off work either way. A new server name for an `other` service needs its username and key again. The SMTP login and key are encrypted with `POLICYDESK_EMAIL_ENCRYPTION_KEY` (the join-code key or service role key if unset) and are never returned. Set the dedicated key to a stable random secret and back it up; adding it later keeps saved services readable.

Workspace join codes are hashed for validation and encrypted for owner-only reveal. Set `POLICYDESK_JOIN_CODE_ENCRYPTION_KEY` to a stable random secret in each backend environment; if omitted, the service role key is used to derive the encryption key. Keep this secret stable so previously created codes can still be revealed. Apply the `20261020000000_workspace_join_code_recovery.sql` migration before using code reveal in an existing database. Codes created before the migration cannot be recovered because only their hashes were stored.

## Server installs

A company server sets these; `pnpm start`, tests and CI set none of them and behave as before. A wrong or missing value stops the API at start with a message that names the setting.

| Setting | Meaning |
| --- | --- |
| `POLICYDESK_INSTALL_KIND=server` | Turns the API documentation pages (`/docs`, `/redoc`, `/openapi.json`) off and requires the next two settings. |
| `POLICYDESK_CONNECTION` | `auto`, `files`, `own`, `proxy` or `http`. `http` means not encrypted, so email services cannot be saved. |
| `POLICYDESK_TRUSTED_WEB_SERVER` | The one IP address of the web server in front of the API. Only its `X-Forwarded-For` and `X-Forwarded-Proto` headers are believed. |
| `POLICYDESK_APP_BASE_URL`, `POLICYDESK_API_BASE_URL` | The addresses people use: `https://` (`http://` when the connection is `http`), never localhost. |
| `POLICYDESK_GITHUB_WEBHOOKS` | `true` or `false`. Unset, only `auto` gets a webhook. `own` and `http` never do. |

The web server must send the visitor's address as the last `X-Forwarded-For` value. Start uvicorn with `--no-proxy-headers`, as `scripts/run-backend.mjs` does: the API applies the trusted address itself.

`GET /api/v1/health/ready` needs no sign-in and answers `{"status":"ok"}`, or `503` `{"status":"unavailable"}` when the database does not answer. It also answers during maintenance. The Platform owner reads the install kind, connection type and addresses from `GET /api/v1/platform/server`.

## Sign-in rate limiting

Repeated failed sign-ins are limited so passwords cannot be brute-forced. The limits apply to `POST /api/v1/auth/sign-in` and to the current-password check of `POST /api/v1/auth/me/password`, and count failures inside a rolling 15-minute window:

| Key | Limit | What it stops |
| --- | --- | --- |
| per email address (case-insensitive) | 10 failed sign-ins | guessing one account's password |
| per client address | 30 failed sign-ins | walking through many accounts from one machine |
| per signed-in account | 10 wrong current passwords | guessing the current password of a stolen session |

Every failed attempt counts, whether or not the email exists — an unknown email and a wrong password get the same answer, so the limit never reveals which emails have accounts. A **successful** sign-in does not count and clears that email's counter. Over the limit the API answers `429` with `{"detail": "Too many sign-in attempts. Try again in a few minutes."}` and a `Retry-After` header (seconds until the oldest failure leaves the window). Nothing is locked: there is nothing to unlock, just wait — the window slides and the counter clears by itself, and a successful sign-in clears it immediately.

The numbers are defaults in [`src/policydesk_api/core/config.py`](src/policydesk_api/core/config.py) (`sign_in_failures_per_email`, `sign_in_failures_per_address`, `password_change_failures_per_user`, `rate_limit_window_seconds`) and can be overridden per environment, for example `POLICYDESK_SIGN_IN_FAILURES_PER_EMAIL=20` in `apps/backend/.env`.

The counters live in the API process's memory: `pnpm start` runs a single uvicorn, so one process sees every request. Behind a load balancer, or with several workers or replicas, each process keeps its own counters and the effective limit is the sum over the processes. Memory is bounded: the limiter keeps at most `rate_limit_max_tracked_keys` (10,000) keys, drops keys whose window has passed, and stops tracking new keys past the cap rather than blocking anyone. The client address is the socket peer; `X-Forwarded-For` is not trusted, so behind a proxy every request appears to come from the proxy until uvicorn's proxy-header support is configured.

## API routes

- `/api/v1/auth/*` — proxies sign-in, sign-up, refresh, sign-out, current user, and profile updates to Supabase Auth. Sign-in is rate-limited ([Sign-in rate limiting](#sign-in-rate-limiting)): too many failed attempts answer `429` with a `Retry-After` header.
- `GET /api/v1/auth/capabilities` (public) — what the sign-in pages may offer: `{"registration": "open" | "inviteOrCode", "registrationPolicyAvailable", "emailLinkState": "available" | "off" | "https_required", "passwordRecovery": "email" | "contactPlatformOwner"}`. `passwordRecovery` is `email` only when links can be emailed. Registration is read on every call; the email state is remembered for 30 seconds. Unreadable settings answer `inviteOrCode` with `registrationPolicyAvailable: false`, and `off`. It stays reachable during maintenance.
- `POST /api/v1/auth/me/password` (`{"currentPassword", "newPassword"}`) — the signed-in person changes their own password; success is `204 No Content`, this device stays signed in and every other one is signed out. The API checks the current password with the service-only database function `check_account_password`, then Auth `PUT /user` saves the new one with the person's own token; no session is created for the check. Errors are `{detail, code}`: `400 current_password_incorrect` or `password_unchanged`, `422 password_rejected` (Auth's password rules), `503 temporarily_unavailable`. `newPassword` must be 8–72 UTF-8 bytes (`422`). The request carries no user id. Auth's `require_current_password` setting (`[auth.email]` in `supabase/config.toml`) makes Auth ask for it too; the API does not rely on it. Where the database cannot check (migration not applied yet, or a password hash it does not handle), or a hosted project asks to sign in again first, the change goes through the service role and signs out every device.
- `/api/v1/policies` and `/api/v1/policies/activity` — policy records and activity history.
- `GET /api/v1/workspaces/{workspace_id}/policies?status=active&limit=50&offset=0` — paginated external-consumer endpoint (`external` OpenAPI tag); `status` defaults to `active` and excludes scheduled/expired policies using UTC today (override with `on=YYYY-MM-DD`). Auth: a workspace API key with `policies:read` or a signed-in member's Bearer token (the dependency tells them apart by the key's `pdk_live_` shape). A key reads `active` and `inactive` policies of its own workspace only (`403` for `draft`, `pending`, `rejected`) and is limited per minute; see [`docs/help/api/list.md`](../../docs/help/api/list.md).
- `GET /api/v1/scanner/policies` (also `GET /api/v1/workspaces/{workspace_id}/scanner/policies`)[`?on=YYYY-MM-DD`][`&enabled=true`] — every `active` and `inactive` policy in one response, for the scanner (`scanner` OpenAPI tag). Key only, scope `scanner:policies:read`; user sessions and `policies:read` keys get `401`/`403`. The workspace is the key's own (no workspace ID needed on the short address; a `workspace_id` in the query or headers is ignored, and the longer address refuses a workspace that is not the key's own with `403`). Ordered by `id`, with `enabled`, `severity`, `version`, a `contentHash` and a weak `ETag` (`W/"<contentHash>"`) (`If-None-Match` gives `304` after the key is checked). More than 5,000 policies or 1.5 MiB gives `413`; the list is never truncated. Responses of 1 KiB or more are gzipped for clients that ask, app-wide. Limited to 30 requests per key per minute, shared across both addresses. See [`docs/help/api/README.md`](../../docs/help/api/README.md).
- `/api/v1/policies/{id}/submit`, `/approve`, and `/reject` — the review workflow, available only when the workspace has policy review on (`409` otherwise) and limited to security admins and the owner (a submitter who is not the only writer needs someone else to approve). `POST /api/v1/policies/{id}/publish` publishes a draft when review is off. `/history` is the per-policy history. `PATCH /api/v1/policies/{id}/status` turns published policies on or off and is limited to security admins and the owner. Reviewers can read everything but change nothing.
- `POST /api/v1/policies/export?workspace_id=…` — policies with their approval history as one Markdown file for auditors, limited to the owner and security admins. Send `{"policyIds": [...]}` for the policies on screen or picked, or `{}` for all; `localDate` decides "Starts" and "Ended". One file holds up to 500 policies and 10,000 history entries, a person may export 5 times in 15 minutes per workspace, and each export is written to the audit log.
- `GET` and `POST /api/v1/api-keys`, `POST /api/v1/api-keys/{id}/revoke` — workspace API keys for external tools (owner and security admins only; the secret is shown once and only its SHA-256 is stored). External routes authenticate with `require_api_key(scope)` from `api/api_key_auth.py`. See [`docs/help/api/README.md`](../../docs/help/api/README.md#get-a-key) and, for running the server, [`docs/api-keys.md`](../../docs/api-keys.md).
- `GET` and `PUT /api/v1/workspace-settings` — the workspace's policy review setting (off by default). Any active member can read it; only the owner can change it.

The API decides a saved policy's status from the review setting and is the only writer: `20261025000000_optional_policy_review.sql` revokes direct `insert`/`update` on `policies` from user tokens. Deploy that migration and this API version together.
- `/api/v1/labels` — workspace label CRUD and policy label propagation.
- `/api/v1/workspace-members` — membership, invitations, and expiring join-code actions.
- `GET /api/v1/integrations/github/status` — whether this server has a GitHub App configured.
- `GET /api/v1/integrations/github/app/visibility` — `{"visibility": "public" | "private" | "unknown"}`: whether accounts other than the App's own can install it, from an anonymous `GET /apps/{slug}` against `POLICYDESK_GITHUB_API_URL` (cached; `refresh=true` re-asks, platform owner only). Rate limits and network errors are `unknown`.
- `GET /api/v1/integrations/github/install-url` — where **Connect GitHub** goes (install or authorize page) with a signed, 10-minute `state`; `new_account=true` forces the install page. Only the active owner of this workspace.
- `GET` and `POST /api/v1/integrations/github/pending-installations` — list and connect the accounts an owner may choose after authorizing. Owners only, as above. Each listed account also carries `avatarUrl`, `viewerLogin` (the GitHub login of the person choosing) and `repositoryCount`; any of them may be `null`.
- `GET /api/v1/integrations/github/callback` — GitHub App Callback URL. Redirects to `{POLICYDESK_APP_BASE_URL}/{workspaceId}/repositories` with `?github=confirm&installation=…&token=…` after an install (the web app then finishes with `POST pending-installations`), `?github=choose&token=…` when the owner still has to pick an account, `?github=connected` when the workspace already had that installation (it is refreshed), or `?github=error&reason=<code>`. It never links a new account itself.
- `POST /api/v1/integrations/github/webhook` — signed GitHub webhooks. Deliveries are deduplicated by `X-GitHub-Delivery` and processed after the response.
- `GET /api/v1/integrations/github/user/authorize-url`, `POST` and `DELETE /api/v1/integrations/github/user` — link or unlink the signed-in person's own GitHub account.
- `/api/v1/repository-connections` — list connections with every repository the installation can see and whether each is linked (any active member), `POST /{id}/sync` to sync now, `PUT /{id}/linked-repositories` with `{"repositoryIds": [...]}` to choose which repositories the workspace follows, and `DELETE /{id}` to disconnect (owners, as above). Unlinking a repository deletes its imported pull requests. Disconnecting removes Zentra's copy only; uninstall the app on GitHub to revoke its access.
- `/api/v1/review-requests` and `/api/v1/review-requests/{id}` — imported pull requests and their changed files. `state` defaults to `open`; pass `all` for every state.
- `GET /api/v1/workspaces/{workspace_id}/search?q=<text>` — searches pull requests by title or number and, for owners and security admins, security reviews by title or pull request number (including kept titles from disconnected repositories, ignoring stale kept titles once a live pull request row exists). Uses the service-only `public.search_workspace` database function (`20270116000000_workspace_search.sql`) so exact > prefix > contains ranking runs before `LIMIT 5` in a single round trip. Reviewers receive an empty `reviews` list so nothing reveals whether matching reviews exist. Query text is capped at 100 characters, escaped as plain text (`\`, `%`, `_`) inside Postgres, and limited to 60 requests per person and workspace per minute plus at most 2 searches running at once per person (`search_limit`, `search_window_seconds`, `search_max_concurrent`). Single digits and `#123` match pull request numbers; other text shorter than 2 characters returns empty groups.
- `GET /api/v1/review-requests/{id}/status` — read live from GitHub: checks, mergeability, review decision, and what the caller may do (any active member). `POST /{id}/merge` (`{"method", "headSha", "title", "message"}`), `/close`, and `/reopen` act with the caller's GitHub account; security admins and the owner only.

The workspace route currently accepts the existing action payload so the UI migration stays small. New API resources should use explicit HTTP operations and resource paths.
- `POST /api/v1/me/avatar` (multipart, field `file`) and `DELETE /api/v1/me/avatar` — the signed-in person's own profile picture. The response is `{"avatarUrl": …}` (or `null` after a delete), and `GET /api/v1/auth/me` carries the same `avatarUrl`.
- `POST /api/v1/workspaces/{workspace_id}/banner` (multipart, field `file`, optional field `icon`) and `DELETE /api/v1/workspaces/{workspace_id}/banner` — the workspace's banner image, admins only; members and anyone outside the workspace get `403`, like the other workspace endpoints. The response is `{"bannerUrl": …}`, and the workspace list (`list-workspaces`), `update-workspace`, and `GET /api/v1/workspace-settings` responses include `bannerUrl`. `icon` is an optional second picture: the 192 px square is made from it instead of from the middle of `file`; the wide copy and the placeholder always come from `file`. It passes the same checks and limits as `file`, and the two together must fit in the one request limit below. If either is refused, nothing is saved and the message names it (`Workspace banner` or `Small workspace banner`). Two files are still one upload: one picture change, one audit entry. Deleting the workspace removes every file in its banner folder; if storage does not answer, the workspace is still deleted and the failure is logged.

Both uploads are validated on the server from the file's bytes (never the filename or the content type): PNG, JPEG, or WebP only, at most 10 MB each, and at most 50 megapixels for JPEG or 16 for PNG and WebP. The two upload routes also stop reading a request body over 11 MB (`413`, see the limits below), give the body 60 seconds to arrive (`408`) and read none of it before the sign-in is checked. Each person has one picture change (upload or removal) running at a time, and at most 20 in 10 minutes (`picture_change_limit`, `picture_change_window_seconds`); over either, the answer is `429` with `Retry-After`. Anything refused is answered with a readable message, saves nothing and leaves the current picture in place.

Every request body has a size limit: 2 MB, except 25 MB for the GitHub webhook (GitHub's own cap on a payload) and 11 MB for the two picture uploads (`core/body_limit.py`). A declared `Content-Length` over the limit is refused before anything is read, a body without one stops being read at the limit, and both get `413` with `{"detail": …}` and `Connection: close`.

Every accepted upload is converted to WebP and only the converted copies are saved, never the original: a 192 px square for a profile picture; for a banner a copy up to 1200 px wide (cropped between 16:7 and 3:1), a 192 px square for menus, and a 16 px placeholder stored on the workspace (`banner_placeholder`, none for transparent banners). Rotation is applied, colours are converted to sRGB, transparency is kept, animations keep their first frame and all metadata (including a photo's GPS position) is removed. Responses with a banner carry `bannerIconUrl` and `bannerPlaceholder` next to `bannerUrl` (invites: `workspaceBannerIconUrl`, `workspaceBannerPlaceholder`); both are `null` for pictures uploaded before conversion, until `pnpm convert-pictures --convert` has converted them ([how-to](../../docs/operating.md#convert-pictures-uploaded-earlier)).

Conversion runs in a child process without the server's environment variables, one at a time (four more may wait, then `503`), for at most 10 seconds (for a banner with `icon`: one child for each file, one after the other in the same turn, sharing the 10 seconds). The child limits its own processor time (10 seconds), open files and file writes, so it also stops if the API is gone, and on Linux it has a 512 MB memory limit; macOS and Windows do not enforce that one, so there the pixel and time limits apply. It is a separate process, not a sandbox: it runs as the server's user. Its answer is checked before anything is stored. The one-at-a-time rule is per API process.

Images are stored in the public `avatars` and `workspace-banners` Supabase Storage buckets under unguessable uuid names, written only with the service role, and the previous objects are deleted on replace. `20261214000000_profile_and_workspace_images.sql` creates the buckets, `public.profiles`, and `workspaces.banner_url`; `20270101000000_banner_placeholder.sql` adds the placeholder. Apply them with this API version. Rollback: delete the two buckets' objects and rows in `storage`, drop `workspaces.banner_url` and `workspaces.banner_placeholder`, and drop `public.profiles`.

## Scheduled jobs

`pnpm start` launches the job runner alongside the API and web client, including in LAN mode. In-app updates let jobs drain and hold their locks during local migrations and database restoration. Remove any old cron entries once the runner is enabled.

For a standalone or container deployment, run this from `apps/backend` with the API's Python environment and settings:

```sh
PYTHONPATH=src python -m policydesk_api.jobs.runner
```

If the backend package is installed in the environment, omit `PYTHONPATH=src`.

| Module | Server-local schedule |
| --- | --- |
| `capture_training` | Every minute |
| `purge_auth_admissions` | Hourly, on the hour |
| `reconcile_repositories` | Hourly, on the hour |
| `reconcile_scans` | Daily at 02:20 |
| `purge_notifications` | Daily at 03:10 |
| `policy_end_reminders` | Daily at 04:00 |
| `send_email` | Always running; looks for queued email every 2 seconds |

The runner staggers jobs on startup. After startup or sleep, each daily job picks up its latest missed slot once. The interval jobs begin at their next scheduled boundary and skip older intervals. Repository and scan reconciliation skip quietly until a GitHub App is configured. Training capture skips file fetching without an App and still purges expired text. If the database is unavailable, the runner backs off retries for that job from 5 minutes up to 1 hour. On Ctrl+C or SIGTERM, the runner stops scheduling and gives active jobs up to 30 seconds to finish. `send_email` is told to stop by closing its input, and finishes the email it is sending; run by hand, it sends what is due and ends.

Run `python -m policydesk_api.jobs.<module>` with the same environment to run one job manually. It skips if another process holds that job's lock. The runner uses OS file locks so a crashed process cannot leave a stale lock. Every runner and manual command for the same database must use the same state directory on a filesystem that shares OS locks. By default it is grouped by Supabase URL under `$XDG_STATE_HOME/zentra/jobs` (or `~/.local/state/zentra/jobs`), and under `%LOCALAPPDATA%\zentra\jobs` on Windows. Run cron entries under the same OS user and settings as the runner. For containers, set `POLICYDESK_JOBS_STATE_DIR` to an absolute path on a shared volume and use a UID that can access the same files. Keep that directory private and persistent across restarts.

For health checks, read `<module>.json` in that directory. Each file contains the most recent attempt's outcome and UTC timestamps, the last scheduled slot in UTC for interval jobs or server-local time for daily jobs, and any retry deadline as a Unix timestamp. The files are replaced atomically and contain no credentials or job data. Lifecycle logs report job names and outcomes. Manual commands return 1 on failure.

## GitHub repository integration

Apply `20261022000000_repository_integrations.sql`, `20261023000000_repository_linking.sql`, `20261024000000_repository_connection_sync.sql`, and `20261025120000_pull_request_actions.sql` before using the routes above.

### Quick start: connect GitHub from the app (once per installation)

Zentra has no shared GitHub App. Each installation creates its own, so your repository data and credentials stay with you. An owner does it in the app, using GitHub's App-manifest flow:

1. Set `POLICYDESK_API_BASE_URL` (where GitHub and browsers reach this API, default `http://localhost:8000`) and `POLICYDESK_APP_BASE_URL`, and apply `20261215000000_in_app_github_app.sql`.
2. The platform owner (first-run wizard or **Settings > GitHub App**) clicks **Connect GitHub**. The App is registered under the GitHub account they are signed in to, or under an organization they name (which needs permission to create GitHub Apps there). The App is always **public**, so any account can install it; registering it does not decide which account a workspace uses.
3. GitHub shows **Create GitHub App** with everything filled in. After confirming, GitHub returns to the API, which exchanges the one-time code for the App's credentials and stores them encrypted.
4. Each workspace owner clicks **Connect GitHub** on the **Repository** page and installs the App on their own account or organization. A workspace only sees the installation its owner linked.

**Apps created before this change may be private**, which limits installs to the account the App is registered under. **Settings > GitHub App** says so ("Only <account> can install this app"). GitHub has no API to change it: open the App's **Advanced** settings on GitHub, click **Make public**, then **Check again**.

Because the App is public, strangers can install it. Their installations are linked to no workspace, so their webhooks are answered and dropped without being stored or processed.

Only the active owner of the workspace being connected may do this; security admins and reviewers are refused, also when they own another workspace. The state value that travels to GitHub and back is signed, expires after 10 minutes, is bound to that user and workspace, and works once. Connecting again while an App exists needs `confirmReplace: true`, and only an owner of the workspace that connected it may replace it; repositories connected through the old App stop syncing. An App set in `POLICYDESK_GITHUB_APP_*` settings (manual setup) is managed by the server and cannot be replaced from the app.

The private key, client secret and webhook secret are Fernet-encrypted (with `POLICYDESK_JOIN_CODE_ENCRYPTION_KEY`, or the service role key if unset) in `github_app_credentials`, a table only the API's service role can read. Changing that key makes the stored App unreadable: the app then refuses to connect or replace (503) instead of guessing, so delete the row in `github_app_credentials` and connect GitHub again. A temporary database error is handled the same way, and the API keeps using the App it already had. They are never logged or returned. Stored credentials win over `POLICYDESK_GITHUB_APP_*`, and other API processes pick up a first connection at once and a replaced App within 30 seconds.

A local API cannot receive webhooks, so the App is created without one; with an `https` public `POLICYDESK_API_BASE_URL`, the manifest includes the webhook.

#### API for the web client

| Endpoint | Purpose |
| --- | --- |
| `GET /integrations/github/app/status?workspace_id=` | Any member: whether an App is connected, its slug and target, installation state, and what the caller may do (with no App yet, `canManage` is true only for a workspace owner who is also the platform owner). No secrets. |
| `POST /integrations/github/app/manifest` | Owner: body `{workspaceId, target: "personal" \| "organization", organization?, confirmReplace?}` (the App is always public). While the server has no App, the caller must also be the platform owner (403 otherwise; the callback checks again and answers `not_admin`). Returns `{postUrl, manifest, state, expiresInSeconds, appName, target}`; the browser POSTs `manifest` (JSON string, form field `manifest`) to `postUrl`. |
| `GET /integrations/github/app/callback?code&state` | GitHub's redirect (no session). Always 302s: to the App's install page on success, or to `{app}/<workspaceId>/repositories?github_app=error&reason=<reason>`. Reasons: `invalid_state`, `expired_state`, `not_admin`, `cancelled`, `already_connected`, `owner_mismatch`, `github_error`. |
| `POST /platform/github/app/manifest` | Platform owner only (first-run wizard; 401 anonymous, 403 everyone else including workspace Owners). Body `{target: "personal" \| "organization", organization?}` (the App is always public), no workspace and no replace flag. Same response shape as the workspace endpoint. 409 `{detail: {reason: "already_connected" \| "server_settings", message}}` when an App exists; it never replaces one. The callback then redirects to `{app}/setup/github?result=connected\|cancelled\|github_error\|already_connected\|not_owner`. |

Rollback: stop using the routes and delete the row in `github_app_credentials` (the App then falls back to the `POLICYDESK_GITHUB_APP_*` settings); the two tables can be dropped.

### Connecting a workspace

A workspace owner opens **Code review** (under **GitHub** in the sidebar) and clicks **Connect GitHub**. Security admins and reviewers see the connected repositories but cannot connect or disconnect them.

**Only the person who clicked Connect GitHub can finish.** GitHub's redirect is a plain browser navigation, so the API cannot tell whose browser it is in. If it linked the account right there, an owner could send their install link to someone else and receive that person's installation in their own workspace. The callback therefore only returns a 10-minute token naming the user who started, and the link is made when the signed-in web app sends it back as that same user, who must still be an owner of some workspace. Someone who followed another person's link gets "This GitHub approval belongs to another session" and nothing is connected.

**Access rule:** the person connecting must control the account, not only see it. A personal account can be connected only by that GitHub user. An organization can be connected only by one of its active owners (`GET /user/memberships/orgs/{org}` must answer state `active`, role `admin`), because the connection covers the whole installation, including repositories added later. Anything GitHub does not clearly confirm is refused, as are suspended installations. The same check applies after installing, after authorizing and when reconnecting.

That check needs the App's organization permission **Members: read**. An App registered earlier does not have it: the platform owner adds it in the App's settings on GitHub, then an owner of each organization approves it on the installation. Until then that organization cannot be connected (the screens say so); existing connections keep working. Because the App asks for an organization permission, only organization owners can install it on an organization.

- First time, GitHub shows its install page. After **Install**, the owner is back on Code review while the import runs.
- If the app is already installed somewhere, GitHub asks the owner to authorize instead (its install page would not return), then the owner picks the account.
- An account can be connected to only one workspace at a time.

Repositories picked while installing are linked; ones the app gains access to later wait until an owner adds them from **Add repositories**. Open pull requests, changed files, and patches are imported for linked repositories only. Disconnecting removes Zentra's copy; uninstall the app on GitHub to revoke its access.

### Checks and pull request actions

A pull request page lists every check run and commit status on the latest commit, with its workflow or app, state, duration, and a link to the job, and marks the required ones. While anything is running the page refreshes every few seconds. The one-word CI result in the review queue is as of the last sync, check webhook, or visit to the pull request. It also shows conflicts, the review decision, and the branches.

Security admins and the owner can merge (with the methods the repository allows, and an editable commit title and message), close, and reopen; reviewers are read-only. **Zentra never does this as the App.** The first time, a person clicks **Authorize GitHub**; every change is then made with their own GitHub authorization, so GitHub applies their permissions and branch protection and records them as the author. A merge names the commit they were looking at, so newer commits are never merged unseen. Unavailable actions say why; GitHub's own refusals are shown as they are.

Each person's GitHub token is stored encrypted (with `POLICYDESK_JOIN_CODE_ENCRYPTION_KEY`, or the service role key if unset) in a table only the API can read. Changing that key makes everyone authorize again. **Stop using this account** deletes the token from Zentra; people revoke the App's access under **GitHub > Settings > Applications**.

#### App permissions

| Repository permission | Access | Used for |
| --- | --- | --- |
| Metadata | Read-only | Listing repositories |
| Pull requests | Read and write | Importing, closing, reopening |
| Contents | Read and write | Merging |
| Checks | Read and write | Reading check runs. Write is for a planned app-owned "Zentra review" check run; nothing writes one yet |
| Commit statuses | Read-only | Commit statuses |
| Actions | Read-only | Workflow names beside checks; planned reading of scanner job logs and artifacts |

The write level on **Checks** and the **Actions** permission are asked for now so that account owners approve new permissions once. Pages work with **Checks: Read-only**, and Zentra does not report it as missing.

GitHub may still refuse to merge a pull request that changes files under `.github/workflows` without the **Workflows** permission, which Zentra does not ask for. Merge those on GitHub.

#### An App created before pull request actions

Such an App can only read pull requests. Nothing breaks: the pull request page says which permissions are missing and who has to act.

1. Whoever manages the App opens **GitHub > Settings > Developer settings > GitHub Apps > the app > Permissions & events**, sets the permissions above, subscribes to **Check run**, **Check suite**, and **Status** if the webhook is on, and saves.
2. GitHub asks the owner of each account where the App is installed to approve. The owner opens **Settings > Applications > the app > Configure** (for an organization, **Organization settings > GitHub Apps**), clicks **Review request**, and accepts the new permissions.

Until an owner approves, the installation keeps its old permissions.

### Keeping data current

Webhooks deliver changes as they happen. GitHub cannot reach a local API, so without a public URL data changes on **Sync now** or during [scheduled reconciliation](#scheduled-jobs). Reconciliation re-syncs each active connection and reports a failure if any connection failed.

### Going to production

**Recommended: a separate production app**, so development never shares credentials or callback addresses with production. Set `POLICYDESK_API_BASE_URL` and `POLICYDESK_APP_BASE_URL` to the production https addresses, then connect GitHub from the app as above: the manifest then includes the webhook. Choose an organization as the target to have it own the App. Manually created apps must be made public under **GitHub > Settings > Developer settings > GitHub Apps > the app > Advanced**. Apps created from Zentra are public already.

**Alternative: edit the existing app** in **GitHub > Settings > Developer settings > GitHub Apps** (under the organization if it owns the app). Change **Homepage URL** and **Callback URL**, activate the webhook with `{API}/api/v1/integrations/github/webhook` and the secret from `POLICYDESK_GITHUB_WEBHOOK_SECRET`, subscribe to **Pull request**, **Check run**, **Check suite**, and **Status**, and under **Advanced** make the app public if other accounts will install it. Local development can no longer use that app.

**Secrets and settings on the host** (API and reconcile job alike):

- The five `POLICYDESK_GITHUB_APP_*` values and `POLICYDESK_GITHUB_WEBHOOK_SECRET` (listed under Manual setup).
- `POLICYDESK_APP_BASE_URL` and `POLICYDESK_CORS_ORIGINS` with the production web address.
- `POLICYDESK_SUPABASE_URL`, `POLICYDESK_SUPABASE_ANON_KEY`, `POLICYDESK_SUPABASE_SERVICE_ROLE_KEY`, and `POLICYDESK_JOIN_CODE_ENCRYPTION_KEY`.
- The client build needs `VITE_API_BASE_URL` only. Never give it any of the secrets above.
- The web client sends `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` from the Vite dev server and `vite preview`. This repository does not serve the built `dist/` folder, so if you host it yourself, send those two headers from your web server or CDN, so other websites cannot show Zentra in a frame.

**Database:** apply every file in `supabase/migrations/` in filename order. A database that predates repository integration needs `20261022000000_repository_integrations.sql`, `20261023000000_repository_linking.sql`, `20261024000000_repository_connection_sync.sql`, and `20261025120000_pull_request_actions.sql`.

**Reconciliation:** run the [scheduled jobs runner](#scheduled-jobs) with the same settings as the API and monitor its outcomes.

**Rotating secrets:**

- Private key: generate a new key on GitHub, update the host, restart, then delete the old key.
- Client secret: generate a new one, update the host, restart, then delete the old one. It also signs the connect request, so anyone midway through connecting has to start again.
- Webhook secret: change it on GitHub and the host together. Deliveries rejected in between are picked up by reconciliation.

**Switching apps:** a connection belongs to the app that created it. If an existing database moves to a different app, an owner must **Disconnect** each connection, click **Connect GitHub** again, and choose the repositories again. Imported pull requests are removed on disconnect and imported afresh.

### Manual setup

Use this instead of the in-app flow if you prefer to create the app by hand. An App set this way lives in the server settings and cannot be replaced from the app.

1. In GitHub, open **Settings > Developer settings > GitHub Apps > New GitHub App**. Under **Where can this GitHub App be installed?** choose **Any account**, so each workspace owner can use their own.
2. Set **Callback URL** to `{API}/api/v1/integrations/github/callback`, where `{API}` is the base URL of this API.
3. Select **Request user authorization (OAuth) during installation**. GitHub then sends users to the Callback URL after installing (the Setup URL is not used).
4. Set **Webhook URL** to `{API}/api/v1/integrations/github/webhook` and enter a random **Webhook secret**, or clear **Active** if GitHub cannot reach the API.
5. Under **Repository permissions**, grant the permissions listed in [App permissions](#app-permissions).
6. With a webhook, under **Subscribe to events** select **Pull request**, **Check run**, **Check suite**, and **Status**. Installation and installation repositories events are delivered to every GitHub App.
7. Generate a private key and a client secret.

Then set these backend settings:

- `POLICYDESK_GITHUB_APP_ID` is the numeric App ID.
- `POLICYDESK_GITHUB_APP_SLUG` is the app's URL name from `https://github.com/apps/<slug>`.
- `POLICYDESK_GITHUB_APP_CLIENT_ID` and `POLICYDESK_GITHUB_APP_CLIENT_SECRET` are the app's OAuth credentials. The client secret also signs the install `state`.
- `POLICYDESK_GITHUB_APP_PRIVATE_KEY` is the downloaded PEM. A single line with literal `\n` separators is accepted.
- `POLICYDESK_GITHUB_WEBHOOK_SECRET` is the webhook secret from step 4.
- `POLICYDESK_APP_BASE_URL` is the web app address users return to.
- `POLICYDESK_GITHUB_API_URL` defaults to `https://api.github.com`. Change it only for GitHub Enterprise Server.

### Scanner reconciliation

The scheduled runner reconciles scans nightly. It repairs
workflow deliveries from the last seven days across active linked repositories.
Opening a pull request also checks its current head in the background, at most once
per repository and head every five minutes. Each reconciliation checks up to the
five most recent attempts per workflow run.

### Scanner review decision events

The review queue exposes its API in OpenAPI under **scan reviews**. Reviewers can
use the scan IDs in a review to load evidence through the existing scan API. A
carried-over decision keeps the original evidence ID in `decision_scan_run_id`.

The service-role-readable `scan_review_events` table is the interface for training
capture. A `completed` or `edited` row is committed with the decision and includes
the event ID, workspace ID, review ID, actor ID, timestamp, and original evidence
scan ID. Its `details` contains the revision, decision, risk type keys, severity,
reason, and catalogue version. Treat the event ID as the delivery identity and
apply only newer revisions to the training record keyed by review ID. Assignment,
carry-over, and supersession events do not create training records. Historical
catalogue membership is available by version through `read_scan_risk_types`.
An unversioned read also returns retired definitions.

### Training data capture

Every `completed` or `edited` review event also writes a training sample, in the same
transaction. A sample is a snapshot of the labels, the scanner output (verdict, reasons,
findings by line, versions), the repository name, PR and commit. It has no foreign key to
the review, scan or repository, so it survives the repository being removed or transferred.
Editing a finished review updates the same sample and adds a history entry. Only evidence
from a trusted scan is captured.

The scheduled capture job fetches file text afterwards, one job per sample, and purges expired text.

Each file is read at the scan's head commit through the GitHub App installation and kept
only if its SHA-256 matches the scan's recorded hash. A mismatch, a missing or oversized
file (over 1 MB), text that is not UTF-8, more than 200 files, or a failed fetch marks the
sample **incomplete** with a reason. An incomplete sample holds no text at all: once the capture ends with a failed file, the text of the files that did verify is withheld too. Jobs are claimed with a lease,
retried with backoff, share the installation's rate-limit cooldown with the pull request
checks, and give up after eight attempts. File text is never logged.

`GET` and `PUT /workspaces/{id}/training-settings` read and change how long file text is
kept: 30 days, 90 days, 1 year, or forever (the default). Only the owner may change it, and
each change is recorded with who made it. Past the limit the purge deletes file text only;
labels, scanner output and history stay, and the sample is marked incomplete.
`PUT /workspaces/{id}/training-samples/{sample_id}/exclusion` excludes a sample from training
exports or includes it again (security admins and owners). Samples are readable only by
security admins and owners of the workspace and are written only by the backend.
