# Policy Desk monorepo

Policy Desk is a place for a team to write and manage its policies, with an optional approval step. This repository contains the web client, FastAPI backend, and Supabase database project, and you can run all of it on your own computer.

- [First installation](#first-installation) — everything local, no cloud account needed.
- [Update](#update) to a newer release.
- [Use a hosted Supabase instead](#use-a-hosted-supabase-instead)

## First installation

### 1. Install the prerequisites

| Tool | Version | Notes |
| --- | --- | --- |
| [Git](https://git-scm.com/downloads) | any recent | |
| [Node.js](https://nodejs.org/) | 22.12 or newer (22.22+ or 24 LTS recommended) | |
| [pnpm](https://pnpm.io/installation) | 10 | `npm install -g pnpm@10` |
| [Python](https://www.python.org/downloads/) | 3.12 or newer | On Debian or Ubuntu also install `python3-venv`. |
| Docker | running | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (macOS, Windows), OrbStack (macOS), or Docker Engine (Linux, with your user allowed to run `docker`). |

Allow about 4 GB of free disk space. You do not need to install the Supabase CLI: it comes with the project.

### 2. Clone and start

```sh
git clone https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient.git
cd SecurityScanner-PolicyClient
pnpm start
```

`pnpm start` is the only command you need, the first time and every time after. It:

1. installs the JavaScript packages, and the Python packages into `apps/backend/.venv`;
2. starts the local Supabase database in Docker;
3. writes any missing settings to `apps/backend/.env` and `apps/client/.env` (values already there are never changed, and keys are never printed);
4. applies pending database migrations;
5. runs the API and the web client.

The first run downloads packages and about 1.5 GB of Docker images, so give it several minutes. It is ready when you see:

```text
Policy Desk is ready:  http://localhost:5173
```

### 3. Create the first account and workspace

1. Open <http://localhost:5173> (use `localhost`, not `127.0.0.1`).
2. Click **Create an account**, enter your name, email address, and a password of at least 8 characters, then click **Create account**. A local installation does not send a confirmation email.
3. Click **Create a workspace**, name it, and click **Create workspace**.
4. On **Choose a workspace**, click your new workspace.

You are the workspace owner. To add a teammate who uses this same installation, open **Team**, click **Create join code**, and share the code; they create an account and choose **Join with a code**. Email invitations are not delivered by a local installation: they stop in the local test mailbox whose address `pnpm start` prints.

Saving a policy publishes it right away. If your team wants a security admin or the owner to approve policies first, open **Settings** in the sidebar, choose **Policy review**, and turn it on; see [Policy review](#policy-review).

### 4. Connect GitHub (optional)

Each installation uses its own GitHub App, registered once from inside Policy Desk: in the first-run wizard or **Settings > GitHub App**, click **Connect GitHub** and confirm **Create GitHub App** on GitHub. It is registered under the GitHub account you are signed in to (or an organization, under **Register it under an organization instead**). This only registers the App: it is public, so each workspace owner then installs it on their own account or organization and picks their own repositories. Policy Desk stores the App's credentials encrypted in its database, so there is nothing to copy and no restart. Only the platform owner can register it (from Settings, they must also own the workspace), and replacing an existing App needs an explicit confirmation. A local API cannot receive GitHub webhooks, so use **Sync now** to pick up changes. The App reads pull requests and checks, and can merge, close, or reopen them; Policy Desk only does that when a person asks, under their own GitHub account. If you prefer to create the App by hand, see [Manual setup](apps/backend/README.md#manual-setup). Details, permissions, and production steps are in [`apps/backend/README.md`](apps/backend/README.md#github-repository-integration).

## Open it on your phone or another computer

By default only this computer can open Policy Desk. To let devices on your network use it:

```sh
pnpm start --lan
```

It prints the address to open, for example `http://192.168.1.20:5173`.

- The phone must be on the **same Wi-Fi** as the computer. Guest networks often block devices from reaching each other.
- **Anyone on that network can open it** and create an account, and traffic (including passwords) is unencrypted HTTP. Use a network you trust, and stop with Ctrl+C when you are done.
- On macOS, if asked whether Python or Node may accept incoming network connections, click **Allow**. Windows asks the same through Defender Firewall (allow private networks). On Linux, open ports 5173 and 8000 if a firewall is on.
- The database is not shared: only the web client and API listen on the network, and the API reaches Supabase on this computer. Your `.env` files are not changed.
- **Connect GitHub from the computer, running plain `pnpm start`.** The GitHub App returns to `localhost`, which on a phone means the phone.
- Copy buttons (for example, copying a join code) do not work on a phone, because browsers only allow them over HTTPS. Reveal the code and type it.
- The web client is built once at startup, so restart after changing client code. Restart too if the computer's address changes.
- If the printed address does not load, the computer may have several networks: `pnpm start` lists the other addresses to try with `--lan-ip <ip>`.

## Stop, restart, update, reset

| To | Run | Your data |
| --- | --- | --- |
| Stop the API and web client | Ctrl+C in the `pnpm start` terminal | kept (the database keeps running) |
| Stop the database too | `pnpm stop` | kept |
| Start again | `pnpm start` | |
| Update to the latest release | the **Update** button in the app, or `pnpm update-app` | kept ([details](#update)) |
| **Erase the local database** | `pnpm stop --delete-data`, then `pnpm start` | **deleted for good**: accounts, workspaces, policies |

The database lives in Docker volumes named after `project_id` in [`apps/backend/supabase/config.toml`](apps/backend/supabase/config.toml), so two copies of this repository on one computer share it unless you give each a different `project_id` and different ports.

## Update

Policy Desk updates from [GitHub releases](https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases), not from `main`. The version you run is shown at the bottom of the sidebar and under **Account settings → About**; click it for **What’s new**, the notes of past releases. A copy that is not on a release shows `dev (abc1234)`.

- **In the app:** the installation’s update admin gets a notice once per release, and the sidebar version says **Update available**. Either opens the notes of every release since yours, then **Continue** and **Update**. Keep the tab and the `pnpm start` terminal open; the app restarts by itself and shows the new version.
- **In a terminal:** stop Policy Desk with Ctrl+C, then run `pnpm update-app` and `pnpm start`. `pnpm update-app --check` only reports.

By default the update admin is the active owner of the workspace created first on this installation, so on a fresh install it is the first person to sign up and create a workspace. On a shared install, set `POLICYDESK_UPDATE_ADMIN_EMAILS` so a chosen operator, not whoever happened to create the first workspace, can update. Being the owner of some other workspace is not enough.

The updater downloads that release's tag, runs `pnpm install:all` and a build, and, if the release adds migrations, backs up the local database before applying them. If any step fails, or the new version does not start, it puts the previous version and database back and says what happened. Your `.env` files are not touched. The log is in `.update/update.log`, and the last three database backups are in `.update/backups/` (they contain your data).

It refuses, and shows the steps to do by hand, when:

- the folder has local changes (including edited ports in `config.toml`) or commits that the release does not contain;
- the folder is not a git clone (for example a downloaded ZIP), or is a shallow clone.

The **Update** button also needs the app to be running from `pnpm start` on this computer, with the local database: it is off with `--lan`, over the network, with a hosted Supabase, and in any other deployment. With a hosted Supabase, `pnpm update-app` updates the code and lists the migrations for you to apply.

After an update the repository is on the release tag rather than a branch. To follow `main` again: `git switch main && git pull`. If an update was interrupted (power loss, closed terminal), run `pnpm update-app --rollback`.

| Setting in `apps/backend/.env` | Effect |
| --- | --- |
| `POLICYDESK_UPDATE_CHECK=false` | The app never asks GitHub about releases. |
| `POLICYDESK_UPDATE_REPOSITORY=owner/name` | Update from your fork's releases. Its code will run on your computer. |
| `POLICYDESK_UPDATE_ADMIN_EMAILS=["you@example.com"]` | Who can update from the app, as a JSON list of addresses. When set, only these accounts can, instead of the owner of the workspace created first. |

The check is an unauthenticated request to the public GitHub API, cached for an hour; when GitHub cannot be reached, the notes fetched last are shown, or a link to the releases page. A private repository is not supported.

On Windows the updater is written to work the same way but has not been tested there; `pnpm update-app` from a terminal is the safer choice.

## Local installations and security

The local setup is meant for your own computer and, with `--lan`, a network you trust. Local Supabase uses well-known default keys and database password, so `pnpm start` runs it on a Docker network that accepts connections from this computer only, and warns if it can still be reached from your network. Starting Supabase any other way (such as `pnpm supabase start` without `--network-id`) opens it to the network. Use a [hosted or properly secured Supabase](#use-a-hosted-supabase-instead) for real company data or a shared server.

## Platform owner and the setup code

The **Platform owner** is a global role for whoever runs the installation. It is separate from the workspace roles, and it gives no access to anyone's workspace data. While an installation has no Platform owner (a new install, or an existing one upgraded to this version), `pnpm start` prints a one-time **setup code** in the terminal: whoever claims the installation with it first becomes the Platform owner (the first-run setup screen that asks for it is coming in a follow-up release). The code works once, expires after 24 hours, and only its hash is stored; `pnpm start` prints a new one.

If the Platform owner account is lost, run `pnpm reset-platform-owner` on the server. It needs the service-role key in `apps/backend/.env`. It removes the Platform owner, keeps every workspace and its data, and prints a new setup code. Any account, including an existing one, can then claim the installation with that code.

## Sign-in rate limiting

Too many failed sign-ins from one place are paused for a few minutes, so passwords cannot be tried over and over. After 10 failed sign-ins for one email address, or 30 from one machine, in 15 minutes, the next attempt is told to wait; a wrong current password on the **Account settings** password form is limited the same way, per account. There is nothing to unlock — just wait, and signing in correctly clears the counter for that email. The numbers and the details are in [`apps/backend/README.md`](apps/backend/README.md#sign-in-rate-limiting).

## Troubleshooting

**"Docker was not found" or "Docker is not running"** — Start Docker Desktop (or OrbStack) and wait until it reports it is running, then run `pnpm start` again. On Linux, `docker info` must work without `sudo`.

### Ports already in use

Policy Desk uses these ports:

| Port | Used by | Where to change it |
| --- | --- | --- |
| 5173 | web client | `POLICYDESK_APP_BASE_URL` **and** `POLICYDESK_CORS_ORIGINS` in `apps/backend/.env` |
| 8000 | API | `VITE_API_BASE_URL` in `apps/client/.env` |
| 54321 | Supabase API | `[api] port` in `apps/backend/supabase/config.toml` |
| 54322 | database | `[db] port` in the same file |
| 54324 | test mailbox | `[local_smtp] port` in the same file |

- Another Supabase project is the usual owner of the 543xx ports. Stop it with `pnpm supabase stop --project-id <its name>` (its data is kept), or change the ports here.
- After changing `[api] port`, delete the `POLICYDESK_SUPABASE_URL` line from `apps/backend/.env` so that `pnpm start` writes the new one.
- If you moved the web client or API and use GitHub, set `POLICYDESK_API_BASE_URL` and `POLICYDESK_APP_BASE_URL` in `apps/backend/.env` to the new addresses, then replace the GitHub App from **Code review** (it asks you to confirm), because GitHub keeps the addresses the App was created with.

**"does not match the running local Supabase"** — A key or address in `apps/backend/.env` is from somewhere else. Delete the line named in the warning and run `pnpm start` again.

**Python was not found, or the environment could not be created** — Check `python3 --version` (Windows: `py -3 --version`) shows 3.12 or newer. On Debian or Ubuntu install `python3-venv`.

**The page says it cannot reach the API** — Open exactly the address `pnpm start` printed, and check the terminal for an API error.

**The first start fails while downloading images** — Check your network or proxy and free disk space, then run `pnpm start` again; finished downloads are reused.

**`pnpm start` stops on migrations** — This happened when a newly pulled migration was older than ones the database already had (branches merge in any order): the Supabase CLI refused to apply it, saying "Found local migration files to be inserted before the last migration on remote database". `pnpm start` and `pnpm update-app` now pass `--include-all`, which applies only the migrations that are missing, in timestamp order; it never changes applied migrations and never deletes data. If applying migrations still fails, ask a developer — nothing was deleted, and the messages above name the file it concerns.

## Policy review

**Policy review** is a per-workspace setting under **Settings** (in the sidebar) → **Policy review**. It is off by default, including for workspaces that existed before the setting was added. Only the workspace owner can change it; everyone else sees its current state.

| | Review off (default) | Review on |
| --- | --- | --- |
| Saving a policy (not as draft) | Publishes it | Submits it for approval |
| Editing a published policy | It stays published (or stays turned off) | It goes back to waiting for approval |
| Submit, approve, reject | Not available | Security admins and the owner approve or reject; another writer approves your own submission unless you are the only one |
| Turning a published policy on or off | Admins only | Admins only |

Turning review off never publishes unreviewed content: policies that are waiting for approval or were rejected return to draft, the change is recorded in their activity history, and the confirmation says how many are affected. Turning review on leaves published and turned-off policies as they are.

## External policies API

A read-only API for external tools and the scanner, using a workspace API key: see [Get your policies in one call](docs/help/api/README.md) for keys and examples, and [Running the API safely](docs/api-keys.md) if you run the server.

## Use a hosted Supabase instead

You do not need Docker for this. Put your project's settings in `apps/backend/.env`, apply the migrations yourself, then run `pnpm start`. When `POLICYDESK_SUPABASE_URL` is not a local address, `pnpm start` runs only the API and web client and never changes the database. Follow [`docs/supabase-setup.md`](docs/supabase-setup.md).

## Structure

- [`apps/client`](apps/client) — React 19, TypeScript, Vite application. It uses TanStack Query for API caching and supports local mock mode.
- [`apps/backend/src/policydesk_api`](apps/backend/src/policydesk_api) — FastAPI application and the only server-side application integration with Supabase.
- [`apps/backend/supabase`](apps/backend/supabase) — Supabase schema, versioned migrations, and local CLI configuration.
- [`docs`](docs) — setup, [releasing](docs/releasing.md) and feature planning notes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for branches and commits, running the tests, reading a test report and changing the database.

## Common commands

- `pnpm start` — set up as needed and run the whole application.
- `pnpm start --lan` — the same, reachable from your network ([details](#open-it-on-your-phone-or-another-computer)).
- `pnpm start --setup-only` — set up and start the database without running the API and web client.
- `pnpm stop` — stop the local database and keep its data.
- `pnpm update-app` — update to the latest release ([details](#update)).
- `pnpm dev:all` — run the client and API only, with the settings already in the `.env` files.
- `pnpm dev` — run the client dev server. Set `VITE_DATA_MODE=mock` to use sample data with no backend.
- `pnpm install:all` — install frontend and backend dependencies without starting anything.
- `pnpm lint` — lint the client.
- `pnpm test:visual` — compare screenshots of the client with the approved images; needs Docker ([details](docs/visual-testing.md)).
- `pnpm build` — type-check and build the client.
- `pnpm supabase status` — inspect the local Supabase stack. It prints local keys.
- `pnpm supabase start --network-id supabase_loopback_policies-client -x realtime,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor` — run after `pnpm stop` to also get Supabase Studio at <http://localhost:54323>. It downloads about 1.4 GB more and prints local keys.
- `pnpm --filter @policydesk/backend db:push` — apply pending migrations to a linked hosted project (review the target before running).
- `uv sync --project apps/backend` — optional alternative for installing FastAPI dependencies with uv.
- `pnpm --filter @policydesk/backend api:dev` — run the FastAPI development server.

For backend boundaries and local API setup, see [`apps/backend/README.md`](apps/backend/README.md).
