# Contributing to Zentra

## Set up

Install the prerequisites listed in the [installation guide](docs/install.md#prerequisites) (Node.js 22.12+, pnpm 10, Python 3.12+, Docker), then:

```sh
git clone https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient.git
cd SecurityScanner-PolicyClient
pnpm start
```

`.nvmrc` and `.python-version` name the versions CI uses.

## Make a change

1. Branch from an up-to-date `main`. Name the branch `<type>/<short-topic>`, for example `feat/policy-export` or `fix/join-code-focus`.
2. Write commits in [Conventional Commits](https://www.conventionalcommits.org/) form: `type(scope): summary`. Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
3. Add or update tests for what you changed.
4. Open a pull request to `main`. Its title must also be a Conventional Commit, because it becomes the commit on `main` when squashed; a check enforces this.
5. Wait for **CI result** to pass, and resolve every review thread.

Dependency updates arrive weekly from Dependabot.

### Labels

CI labels each pull request from what Nx says its changes affect, and removes these labels again when a later push no longer does. Other labels are left alone. Pull requests from forks are labelled when CI finishes.

| Label | When |
| --- | --- |
| `Backend changes` | the API is affected (`apps/backend`, including its migrations) |
| `Client changes` | the web client is affected (`apps/client`) |
| `Full stack` | both of the above |
| `Database changes` | migrations or `apps/backend/supabase` |
| `Test changes` | test code: `tests/`, `apps/backend/tests/`, `playwright.config.ts`, the verify scripts and fake GitHub |
| `CI changes` | workflows, actions, `scripts/ci`, `nx.json` |
| `Documentation` | only documentation changed |

### Auto-merge

To merge as soon as the checks pass, press **Enable auto-merge** on the pull request (or `gh pr merge <number> --auto --squash`). This is GitHub's own feature; the old `automerge` label does nothing.

## Checks

CI uses [Nx affected](https://nx.dev/docs/features/ci-features/affected) to run only what your change can break:

| You changed | CI runs |
| --- | --- |
| A help page (`docs/help`) or `scripts/help` | help content check (`pnpm help:check`) and client build |
| Only other documentation (`*.md`, `docs/`) | nothing |
| `apps/client` | client lint/typecheck/build, mock, stack and visual tests |
| `apps/backend` (not migrations) | backend checks, stack tests |
| `apps/backend/supabase` | migrations check, backend checks, stack tests |
| `tests/e2e`, `playwright.config.ts` | mock and stack tests |
| `tests/visual`, `playwright.visual.config.ts`, `scripts/visual-tests.mjs` | visual tests |
| Shared files (`package.json`, lockfile, `nx.json`, workflows, `scripts/ci`) | everything |

Run the same selection against `origin/main` on your machine:

```sh
pnpm nx affected -t lint typecheck build test    # fast
pnpm nx affected -t migrations-check             # needs Docker
pnpm nx show projects --affected                 # what would run, including e2e
```

| Check | Run it locally |
| --- | --- |
| Client lint | `pnpm lint` |
| Typecheck and build | `pnpm build` |
| Python lint, format (changed files only) and import | `pnpm nx run backend:lint` |
| Python types (`ty`, reported but not blocking yet) | `pnpm nx run backend:typecheck` |
| Python tests (`apps/backend/tests`, markers `unit` and `integration`) | `pnpm nx run backend:test` |
| Migrations apply to an empty database | `pnpm nx run database:migrations-check` |
| End-to-end tests | see below |
| Visual tests (`pnpm test:visual`, needs Docker) | see [Visual tests](#visual-tests) |

Format with `ruff format <files>`. Install the same Python tools as CI with `apps/backend/.venv/bin/python -m pip install --group apps/backend/pyproject.toml:dev` (pip 25.1+).

The visual job is paused in CI (since 2026-12-14) and reports as skipped, so it no longer runs inside the pinned Playwright image. Run it locally with `pnpm test:visual`; see [Visual tests](#visual-tests).

CI also runs CodeQL (skipped for a pull request that only changes documentation), a dependency review (fails on a new high-severity advisory) and the title check.

## End-to-end tests

Install the browser once:

```sh
pnpm exec playwright install chromium
```

| Command | What it runs | Needs |
| --- | --- | --- |
| `pnpm test:e2e:mock` | The web client alone, with sample data in the browser | Node only |
| `pnpm test:e2e:stack` | The web client, API, a fake GitHub and a local Supabase | Docker, `pnpm install:all` |
| `pnpm test:e2e` | Both | |
| `pnpm test:e2e:smoke` | The `@smoke` tests | |

Run one file or test with `pnpm test:e2e:mock tests/e2e/navigation` or `-g "part of the name"`. Add `--ui` to watch.

The tests build the client and serve the production build. While writing a test, `E2E_DEV_SERVER=1` uses the Vite dev server instead.

**Never run tests against a database you care about.** The stack tests create their own throwaway Supabase project (`pd-e2e-…`, ports 583xx) and never touch the `policies-client` project that `pnpm start` uses. Do not set `E2E_ALLOW_DEFAULT_DB`, and do not point `VERIFY_SUPABASE_WORKDIR` at `apps/backend`. If ports 583xx are taken, set `E2E_SUPABASE_PORT_PREFIX` (for example `593`).

### Writing tests

- Put a spec in `tests/e2e/<area>/<topic>.spec.ts`; CI picks up new folders by itself.
- Tag titles: `@smoke`, `@regression`, `@a11y`, and `@mobile` for tests that run at phone width.
- Select by role and accessible name, and wait on what the user sees. No fixed sleeps.
- Set up preconditions through the fixtures (`team`, `openMockWorkspace`, `startSignedIn`), which skip the UI. Sign up through the UI only when sign-up is what you are testing.
- Tests run in parallel, so create your own users and workspaces and never depend on another test's data.

### When a test fails in CI

1. Open the **Playwright tests failed** comment on the pull request (also on the run's summary page).
2. Click the name of the failed test. The report opens on that test, with its error, steps, screenshot and video.
3. Click **View Trace** at the top, or the preview picture under *Traces*, to step through every action, with the page, network calls and console at each moment. Every failed attempt has its own trace: pick *Run*, *Retry #1* or *Retry #2*. A passing attempt keeps none. The `trace` text link under the picture only downloads the zip.

If the report link does not open, download the `playwright-report` artifact from the run, unzip it, and run `pnpm exec playwright show-report <folder>/html`. Reports are removed after 14 days or when the pull request closes. For a pull request from a fork, the report and comment appear a few minutes after CI finishes.

A test listed as **flaky** failed and then passed on a retry. Fix it rather than re-running until it passes.

Reports are public, as the repository is. Tests must never use real credentials or data.

## Visual tests

If your change alters how the web client looks, update the approved screenshots in the same pull request. You need Docker.

```sh
pnpm test:visual          # compare with the approved images
pnpm test:visual:update   # write new ones after an intended change, then commit tests/visual
```

Check every changed image before committing it. [`docs/visual-testing.md`](docs/visual-testing.md) explains how to read a failure, add a component or page, and fix common problems.

## Database changes

- Add a new file to `apps/backend/supabase/migrations/` named `YYYYMMDDHHMMSS_what_it_does.sql`, with a timestamp later than every existing one.
- Never edit or delete a migration that has reached `main`; write another one.
- Update `apps/backend/supabase/schema.sql` to match.
- A migration must apply to an empty database (CI does this) and to one that already has data (say in the pull request what happens to it).
- The API is the only writer of protected tables. Keep row-level security and grants that way.
- Tick the database box in the pull request template.

### How to add a policy field

On the backend, editable policy fields live in `PolicyEditableFields` (`apps/backend/src/policydesk_api/schemas/policy.py`), which `PolicyInput` and `PolicyResponse` both inherit from. `services.policies.MATERIAL_FIELDS` is derived from `PolicyEditableFields.model_fields` — **any field added to `PolicyEditableFields` automatically becomes material**, meaning editing it on an approved policy increments `version` and reopens review when policy review is enabled. If a new editable field should *not* reopen review, exclude it from `MATERIAL_FIELDS` explicitly.

What still needs manual edits on the backend:
- `PolicyInput` re-declares `name`, `description`, and `labels` to add input length constraints (shared descriptions are kept in constants) so `PolicyResponse` stays lenient for historical rows.
- `PolicyResponse._coerce_nullable_defaults` explicitly lists which nullable DB columns coerce to `""`, `[]`, or `1`.
- `services.policies._map_policy` is used by **both** existing client routes and the external route (`list_policy_page`), and stays lenient so unexpected DB values cannot turn into `500` responses. Any new field returned by the API (including the external route) must be added to `_map_policy`.
- The repository uses `.select("*")` and does not list column names.

To add a new policy field:

1. **Database migration** — add a timestamped SQL file in `apps/backend/supabase/migrations/` adding the column to `public.policies`, and update `apps/backend/supabase/schema.sql` to match.
2. **Backend schema & serializer** — add the field to `PolicyEditableFields` (if user-editable; note the `MATERIAL_FIELDS` effect above) or `PolicyResponse` (if system-managed). Add input validation constraints on `PolicyInput` and update `_coerce_nullable_defaults` / `services.policies._map_policy` if the column can be `null` or is returned by existing client routes.
3. **Frontend types & API client** (until OpenAPI TypeScript generation is added) — update `Policy` (and `PolicyFields` / `toPolicyPayload` if editable) in `apps/client/src/libs/policies/types.ts` and `apps/client/src/libs/policies/api.ts`.
4. **Frontend UI & mocks** (if displayed or edited) — update `apps/client/src/components/policy-editor-dialog.tsx`, `apps/client/src/constants/policy.ts`, `apps/client/src/libs/policies/mock.ts`, and `apps/client/src/libs/policy-assistant/mock.ts`.
5. **Tests & docs** — update fake row fixtures in `apps/backend/tests/unit/test_policy_status_rules.py`, `apps/backend/tests/unit/test_policy_activity.py`, and `apps/backend/tests/unit/test_enabled_policies.py`, plus the pages in `docs/help/api/` if consumer-visible.

> **Known follow-ups for full single source of truth:**
> - Generate `apps/client` TypeScript policy types directly from FastAPI's `/openapi.json` (e.g. with `openapi-typescript`).
> - Align frontend/backend length limits (`POLICY_NAME_MAX_LENGTH` is `80` in `apps/client/src/constants/policy.ts` vs `160` in `schemas/policy.py`; `POLICY_SUMMARY_MAX_LENGTH` is `500` vs `10000`).

## CI, for maintainers

- `.github/workflows/ci.yml` (**Policy Platform**) runs on pull requests, pushes to `main`, every 3 hours and by hand. A `plan` job decides which jobs run from `.github/ci-rules.yml`; see `.github/workflows/README.md` for the table, the `ci:full` and `ci:skip-e2e` labels and the Discord setup. Each group of jobs lives in its own `ci-*.yml`, so checks read `Policy Platform / Client / Lint and build`, `Policy Platform / E2E / stack (1/3)` and so on. Post-run issue tracking and Discord notifications run in `ci-notify.yml` (**Policy Platform follow-up**) via `workflow_run`.
- The branch ruleset should require only **CI result**, which fails if any job it covers fails or is cancelled. Add a new group to its `needs`.
- `fork-follow-up.yml` finds CI runs by the name `Policy Platform`; rename both together.
- What each file affects is set by `nx.json`, `.nxignore` and the `project.json` files. Skipped jobs count as passing. Nx Cloud is off.
- Actions are pinned to commit SHAs; Dependabot updates them.
- Workflows with write access (`fork-follow-up.yml`) must never check out or run code from a pull request.
