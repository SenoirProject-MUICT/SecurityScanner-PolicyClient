# Install and run Zentra

Everything runs on your own computer. No cloud account is needed. To use a hosted database instead, see [Use a hosted Supabase](supabase-setup.md).

## Prerequisites

| Tool | Version | Notes |
| --- | --- | --- |
| [Git](https://git-scm.com/downloads) | any recent | |
| [Node.js](https://nodejs.org/) | 22.12 or newer (22.22+ or 24 LTS recommended) | |
| [pnpm](https://pnpm.io/installation) | 10 | `npm install -g pnpm@10` |
| [Python](https://www.python.org/downloads/) | 3.12 or newer | On Debian or Ubuntu also install `python3-venv`. |
| Docker | running | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (macOS, Windows), OrbStack (macOS), or Docker Engine (Linux, with your user allowed to run `docker`). |

Allow about 4 GB of free disk space. You do not need to install the Supabase CLI: it comes with the project.

## Clone and start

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
5. runs the API, web client and [scheduled jobs](../apps/backend/README.md#scheduled-jobs).

The first run downloads packages and about 1.5 GB of Docker images, so give it several minutes. It is ready when you see:

```text
Zentra is ready:  http://localhost:5173
```

## Set up a new installation

The first time, `pnpm start` also prints a one-time **setup code** below that line.

1. Open <http://localhost:5173> (use `localhost`, not `127.0.0.1`). A new installation shows the setup steps.
2. Enter the setup code from the terminal.
3. Create the owner account, or sign in with an existing one. A password needs at least 8 characters. A local installation does not send a confirmation email.
4. Connect GitHub, or skip it for now.
5. Click **Open Zentra**, then create a workspace.

The account from step 3 is the [Platform owner](operating.md#platform-owner-and-the-setup-code): the person who runs this installation. Creating a workspace makes you its owner.

## Add teammates

Teammates use the same installation. Each creates an account, then the workspace owner adds them in one of two ways:

- **Join code.** Open the workspace menu, then **Settings → Members**, click **Join codes**, then **Create join code**, and share the code. They choose **Join with a code**.
- **Invitation.** Invite the email address of an account that already exists. The invitation appears inside Zentra. No email is sent.

## Connect GitHub (optional)

Each installation uses its own GitHub App, registered once from inside Zentra: in the setup steps or under **Settings → GitHub App**, click **Connect GitHub** and confirm **Create GitHub App** on GitHub. It is registered under the GitHub account you are signed in to (or an organization, under **Register it under an organization instead**).

This only registers the App: it is public, so each workspace owner then installs it on their own account or organization and picks their own repositories. Zentra stores the App's credentials encrypted in its database, so there is nothing to copy and no restart. Only the platform owner can register it (from Settings, they must also own the workspace), and replacing an existing App needs an explicit confirmation.

A local API cannot receive GitHub webhooks, so use **Sync now** to pick up changes. The App reads pull requests and checks, and can merge, close, or reopen them; Zentra only does that when a person asks, under their own GitHub account.

If you prefer to create the App by hand, see [Manual setup](../apps/backend/README.md#manual-setup). Details, permissions, and production steps are in [the backend guide](../apps/backend/README.md#github-repository-integration).

## Open it on your phone or another computer

By default only this computer can open Zentra. To let devices on your network use it:

```sh
pnpm start --lan
```

It prints the address to open, for example `http://192.168.1.20:5173`.

- The phone must be on the **same Wi-Fi** as the computer. Guest networks often block devices from reaching each other.
- **Anyone on that network can open it** and create an account, and traffic (including passwords) is unencrypted HTTP. Use a network you trust, and stop with Ctrl+C when you are done.
- On macOS, if asked whether Python or Node may accept incoming network connections, click **Allow**. Windows asks the same through Defender Firewall (allow private networks). On Linux, open ports 5173 and 8000 if a firewall is on.
- The database is not shared: only the web client and API listen on the network, and the API reaches Supabase on this computer. The web client passes profile pictures and workspace banners on from it, and nothing else. Your `.env` files are not changed.
- **Connect GitHub from the computer, running plain `pnpm start`.** The GitHub App returns to `localhost`, which on a phone means the phone.
- Copy buttons (for example, copying a join code) do not work on a phone, because browsers only allow them over HTTPS. Reveal the code and type it.
- The web client is built once at startup, so restart after changing client code. Restart too if the computer's address changes.
- If the printed address does not load, the computer may have several networks: `pnpm start` lists the other addresses to try with `--lan-ip <ip>`.

## Stop, restart, update, reset

| To | Run | Your data |
| --- | --- | --- |
| Stop the API, web client and jobs | Ctrl+C in the `pnpm start` terminal | kept (the database keeps running) |
| Stop the database too | `pnpm stop` | kept |
| Start again | `pnpm start` | |
| Update to the latest release | the **Update** button in the app, or `pnpm update-app` | kept ([details](updating.md)) |
| **Erase the local database** | `pnpm stop --delete-data`, then `pnpm start` | **deleted for good**: accounts, workspaces, policies |

The database lives in Docker volumes named after `project_id` in [`apps/backend/supabase/config.toml`](../apps/backend/supabase/config.toml), so two copies of this repository on one computer share it unless you give each a different `project_id` and different ports.

Something not working? See [Troubleshooting](troubleshooting.md).
