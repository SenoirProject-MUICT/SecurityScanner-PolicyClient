# Back up and restore a company server

Keep regular backups so you can recover from a failed disk, a bad update, or accidental deletion.

## What to back up

A complete company server backup includes:

- The PostgreSQL database (`zentra_db` volume).
- The database settings volume (`zentra_db_config`).
- Uploaded pictures (`zentra_storage` volume).
- `/etc/zentra/` — especially `settings.env`, `secrets.env`, and any certificate files in `certs/`.
- The installed Zentra version (`/etc/zentra/state.json`).

Without `secrets.env`, encrypted values (such as join codes, GitHub App keys, and email service credentials) cannot be read after a restore.

## Schedule and retention

The server backup design takes a backup every night and before every update, keeping:

- 7 daily backups
- 4 weekly backups
- 3 pre-update backups

Store a second copy off the server (encrypted) and keep the backup password somewhere separate from the server. Without the backup password, encrypted backups cannot be restored.

> [!NOTE]
> Automated `sudo zentra backup` and `sudo zentra restore` commands are added by a separate backup-and-restore release. Check `sudo zentra help` on your server to see which subcommands are installed in your version.

## Restore rules

When restoring a backup:

1. Save the current state before replacing anything.
2. Restore into new volumes and verify the backup before switching over.
3. Keep the installation's registration setting.
4. End all open links and signed-in sessions, and cancel waiting emails, before opening Zentra again so old links cannot be replayed.
5. Check the restore with `sudo zentra status`.

Restore works on the same PostgreSQL major version, the same CPU architecture, and with the matching keys from `/etc/zentra/`.

Audit log entries written after the backup timestamp are lost when you restore, just like any other data written after that time.
