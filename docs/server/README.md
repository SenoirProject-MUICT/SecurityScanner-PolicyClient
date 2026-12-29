# Run Zentra on a company server

Guides for the person who installs and looks after a Zentra server. For running Zentra on your own computer with `pnpm start`, see [Install and run Zentra](../install.md) and [Run Zentra for a team](../operating.md).

## Guides

| Guide | What it covers |
| --- | --- |
| [Install Zentra](install.md) | One-command setup, address and HTTPS choices, the first Platform owner, running the installer again, and removing Zentra |
| [Change the address](address.md) | Moving from an IP address to a domain, switching HTTPS mode, undoing a change, and turning off the old address |
| [Update Zentra](update.md) | How server releases are checked, updated, repaired, and rolled back |
| [Back up and restore](backup.md) | What to back up, how backups stay safe, and how restoring works |

## Server commands

Run these on the server with `sudo zentra`:

| Command | What it does |
| --- | --- |
| `sudo zentra status` | Show the address and running services |
| `sudo zentra start` / `stop` | Start or stop Zentra without removing data |
| `sudo zentra logs [service]` | Show the last 100 log lines for all services or one service |
| `sudo zentra setup-code` | Print a one-time setup code while no Platform owner exists |
| `sudo zentra address` | Change the address or HTTPS mode ([guide](address.md)) |
| `sudo zentra reset-owner` | Set a new password for the Platform owner and end all owner sessions and open links |
| `sudo zentra reset-password <email>` | Create a one-time password reset link for a regular user (never the Platform owner) |
| `sudo zentra convert-pictures [options]` | Convert pictures uploaded earlier to smaller copies without camera metadata |
| `sudo zentra mail-relay [status \| set ...]` | Inspect or save SMTP email service settings without printing secrets |
| `sudo zentra uninstall [--delete-data]` | Remove Zentra; keeps data, keys and backups unless `--delete-data` is passed |
| `sudo zentra help` | List available commands |

For details on `reset-owner`, `reset-password`, `convert-pictures`, and `mail-relay`, see [Company server commands](../operating.md#company-server-commands).
