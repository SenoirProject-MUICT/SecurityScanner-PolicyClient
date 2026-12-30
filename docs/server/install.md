# Install Zentra

Install Zentra from a published GitHub release. The installer checks the release signature before it starts anything.

## Install on macOS or Windows

Desktop installers are available in the next release after v1.0.0. Use the [one-line command for your platform](../../README.md#get-started) with Docker Desktop running in Linux container mode on Windows, or Docker Desktop or OrbStack running on macOS. Allow at least 4 GB of free disk space.

Open [http://localhost:8080](http://localhost:8080) and enter the one-time setup code the installer prints. Zentra listens on loopback. Use **Sync now** to fetch GitHub updates. For another port on a fresh installation, download the installer and run `sh install.sh --port 8081` on macOS or set `$env:ZENTRA_PORT = '8081'` before running the Windows command.

- On macOS, settings, release files and manual backups live in `~/.zentra`. Run `zentra` when the installer links it on your PATH, or run `~/.zentra/bin/zentra` directly.
- On Windows, the helper is in `%USERPROFILE%\.zentra\bin`. Open a new PowerShell or Command Prompt to use `zentra`. Docker Desktop keeps settings, release files and manual backups in its `zentra_installer` Linux volume, with database and storage data in separate Compose volumes. In Docker Desktop, open **Volumes → zentra_installer → Stored data** and locate `state/backups` to access the backup files.
- Set `ZENTRA_HOME` before installing to choose a different user folder. On Windows this changes where the helper is written. On macOS use an absolute folder path without spaces or special characters. Keep the Docker volumes when reinstalling to retain your data.

Use `zentra status` to check the stack, `zentra stop` to stop it, and `zentra start` to restart it. Run `zentra backup` for a manual backup and `zentra backup --list` to see existing backups. Run `zentra update` to install a newer signed release. Scheduled backups and updates initiated from the app use Linux server services.

## Linux server

### What you need

- A Linux server with Docker Engine and Docker Compose.
- Root access (`sudo`).
- Ports 80 and 443 open, unless Zentra sits behind your company proxy.
- About 4 GB of free disk space for images and data.

## Run the installer

Download `install.sh` from a published release and run it:

```sh
sudo sh install.sh
```

To see all non-interactive options without changing anything:

```sh
sudo sh install.sh --help
```

The installer asks for:

1. **The address people open.** Use a domain such as `zentra.company.com`, or this server's IP address. `localhost` is refused because other computers cannot open it.
2. **How HTTPS is handled.**

| Choice | When to use it |
| --- | --- |
| Automatic (recommended for a public domain) | Let's Encrypt issues and renews the certificate on ports 80 and 443 |
| Your own certificate files | You already have `cert.pem` and `key.pem` from your IT team |
| Zentra's own certificate | Private IP or internal domain where browsers can accept a self-signed certificate (the installer prints its SHA-256 fingerprint) |
| Behind a company proxy | Another proxy terminates HTTPS and forwards to Zentra |
| Plain HTTP (private network only) | Requires explicit consent (`--accept-no-encryption`) and is refused for public addresses |

With plain HTTP, passwords are not encrypted on the network, API keys are refused over HTTP, and email links stay off until HTTPS is set up.

## Create the first Platform owner

A new installation starts with open registration turned **off**. When the installer finishes, it prints the address and a one-time setup code:

```text
Zentra is ready.

  Open         https://zentra.company.com
  Setup code   XXXX-XXXX-XXXX-XXXX   (works once, for 24 hours)
```

1. Open the address in your browser.
2. Enter the setup code.
3. Create the Platform owner account and choose a password (at least 8 characters, at most 72 UTF-8 bytes).
4. Optionally connect email and GitHub.

If the code expires before you finish, print a fresh one:

```sh
sudo zentra setup-code
```

## Files the installer keeps

| Path | Contents |
| --- | --- |
| `/etc/zentra/settings.env` | Address, connection mode, and network settings (root-only) |
| `/etc/zentra/secrets.env` | Database passwords, signing secret, and encryption keys (root-only; never replace them) |
| `/etc/zentra/certs/` | Certificate files when using your own certificate |
| `/opt/zentra/releases/<version>/` | Verified release files |
| `/var/lib/zentra/` | Server lock and update helper state |

Keep a backup of `/etc/zentra/` together with your database backups. Without `secrets.env`, encrypted values cannot be read.

## Run again or uninstall

- If an install stops partway through, run the same `sudo sh install.sh` command again. What is already done is kept.
- To remove Zentra while keeping data, keys and backups:

  ```sh
  sudo zentra uninstall
  ```

- To delete all Zentra data as well, run `sudo zentra uninstall --delete-data` and type the full site address when asked. Backups are kept.
