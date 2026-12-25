# Troubleshooting

## "Docker was not found" or "Docker is not running"

Start Docker Desktop (or OrbStack) and wait until it reports it is running, then run `pnpm start` again. On Linux, `docker info` must work without `sudo`.

## Ports already in use

Zentra uses these ports:

| Port | Used by | Where to change it |
| --- | --- | --- |
| 5173 | web client | `POLICYDESK_APP_BASE_URL` **and** `POLICYDESK_CORS_ORIGINS` in `apps/backend/.env` |
| 8000 | API | `VITE_API_BASE_URL` in `apps/client/.env` |
| 54321 | Supabase API | `[api] port` in `apps/backend/supabase/config.toml` |
| 54322 | database | `[db] port` in the same file |
| 54324 | test mailbox | `[local_smtp] port` in the same file |

- Another Supabase project is the usual owner of the 543xx ports. Stop it with `pnpm supabase stop --project-id <its name>` (its data is kept), or change the ports here.
- After changing `[api] port`, delete the `POLICYDESK_SUPABASE_URL` line from `apps/backend/.env` so that `pnpm start` writes the new one.
- If you moved the web client or API and use GitHub, set `POLICYDESK_API_BASE_URL` and `POLICYDESK_APP_BASE_URL` in `apps/backend/.env` to the new addresses, then replace the GitHub App under **Settings → GitHub App** (it asks you to confirm), because GitHub keeps the addresses the App was created with.

## "does not match the running local Supabase"

A key or address in `apps/backend/.env` is from somewhere else. Delete the line named in the warning and run `pnpm start` again.

## Python was not found, or the environment could not be created

Check that `python3 --version` (Windows: `py -3 --version`) shows 3.12 or newer. On Debian or Ubuntu install `python3-venv`.

## The page says it cannot reach the API

Open exactly the address `pnpm start` printed, and check the terminal for an API error.

## The first start fails while downloading images

Check your network or proxy and free disk space, then run `pnpm start` again; finished downloads are reused.

## `pnpm start` stops on migrations

This happened when a newly pulled migration was older than ones the database already had (branches merge in any order): the Supabase CLI refused to apply it, saying "Found local migration files to be inserted before the last migration on remote database". `pnpm start` and `pnpm update-app` now pass `--include-all`, which applies only the migrations that are missing, in timestamp order; it never changes applied migrations and never deletes data. If applying migrations still fails, ask a developer — nothing was deleted, and the messages above name the file it concerns.
