# Run Zentra for a team

For the person who runs the installation. To install it, see [Install and run Zentra](install.md).

## Local installations and security

The local setup is meant for your own computer and, with `--lan`, a network you trust. Local Supabase uses well-known default keys and database password, so `pnpm start` runs it on a Docker network that accepts connections from this computer only, and warns if it can still be reached from your network. Starting Supabase any other way (such as `pnpm supabase start` without `--network-id`) opens it to the network. Use a [hosted or properly secured Supabase](supabase-setup.md) for real company data or a shared server.

## Use a hosted Supabase

You do not need Docker for this. Put your project's settings in `apps/backend/.env`, apply the migrations yourself, then run `pnpm start`. When `POLICYDESK_SUPABASE_URL` is not a local address, `pnpm start` runs the API, web client and scheduled jobs against that project without applying migrations. Follow [the hosted setup steps](supabase-setup.md).

## Platform owner and the setup code

The **Platform owner** is a global role for whoever runs the installation. It is separate from the workspace roles, and it gives no access to anyone's workspace data. In **Settings** the Platform owner can update the app, manage the GitHub App, change rate limits, turn features on or off, close the app for maintenance, and hand the role to someone else.

While an installation has no Platform owner (a new install, or an existing one upgraded to this version), the app shows its setup steps and `pnpm start` prints a one-time **setup code** in the terminal. Whoever claims the installation with it first becomes the Platform owner. The code works once, expires after 24 hours, and only its hash is stored; `pnpm start` prints a new one.

If the Platform owner account is lost, run `pnpm reset-platform-owner` on the server. It needs the service-role key in `apps/backend/.env`. It removes the Platform owner, keeps every workspace and its data, and prints a new setup code. Any account, including an existing one, can then claim the installation with that code.

## Convert pictures uploaded earlier

New profile pictures and workspace banners are converted when they are uploaded: smaller, and without the hidden details a camera adds, such as the place a photo was taken. Pictures uploaded before that are still stored as they were sent. Run this on the server to convert them. It needs `apps/backend/.env`, the latest database migrations, and Supabase running; Zentra can stay open. Nothing runs it by itself, also not an update.

1. **Look first.** `pnpm convert-pictures` changes nothing. It lists what would be converted, what is left alone (GitHub pictures, addresses and files it does not know), missing files, and their sizes.
2. **Convert.** `pnpm convert-pictures --convert` makes the new copies, reads them back to check them, and then switches each picture over. The original file stays. A picture that fails keeps its original and is listed; one that somebody changes during the run is left as they set it. You can stop the command and run it again. A converted banner shows in the workspace's audit log as changed by **System**.
3. **Back up the storage.** Take the backup before you delete anything. Use a full path to a private folder outside this one, because the originals still hold the hidden details:

   ```bash
   pnpm supabase storage cp --experimental --recursive ss:///avatars /full/path/backup/avatars
   pnpm supabase storage cp --experimental --recursive ss:///workspace-banners /full/path/backup/workspace-banners
   ```

   For a hosted Supabase, run `pnpm supabase link` first and add `--remote` to both commands. Check that the files are there.
4. **Delete the originals, when you are sure.** `pnpm convert-pictures --delete-originals` lists the originals that no picture uses any more and whose copies still check out, then asks you to type how many there are. **This cannot be undone.** Without a terminal to type in, add `--confirm-count <number>`; a different number deletes nothing.

When somebody replaces or removes a converted picture in the app, its original is removed with it. Files listed as left alone are never changed; look at them yourself if you want them gone.

## Changing a password

Changing your password under **Settings → Account** keeps the device you are using signed in and signs out all your others.

A new local installation has the matching Auth setting (current password required) from the start. An installation that was already running gets it the next time Supabase restarts: run `pnpm stop`, then `pnpm start`. Your data is kept.

## Sign-in rate limiting

Too many failed sign-ins from one place are paused for a few minutes, so passwords cannot be tried over and over. By default, after 10 failed sign-ins for one email address, or 30 from one machine, in 15 minutes, the next attempt is told to wait; a wrong current password on the password form under **Settings → Account** is limited the same way, per account. There is nothing to unlock — just wait, and signing in correctly clears the counter for that email.

The Platform owner can change these limits under **Settings → Rate limits**. The details are in [the backend guide](../apps/backend/README.md#sign-in-rate-limiting).

## Policy review

**Policy review** is a setting of each workspace: open the workspace menu, then **Settings → Approvals**. It is off by default, including for workspaces that existed before the setting was added. Only the workspace owner can open and change it.

| | Review off (default) | Review on |
| --- | --- | --- |
| Saving a policy (not as draft) | Publishes it | Submits it for approval |
| Editing a published policy | It stays published (or stays turned off) | It goes back to waiting for approval |
| Submit, approve, reject | Not available | Security admins and the owner approve or reject; another writer approves your own submission unless you are the only one |
| Turning a published policy on or off | Admins only | Admins only |

Turning review off never publishes unreviewed content: policies that are waiting for approval or were rejected return to draft, the change is recorded in their activity history, and the confirmation says how many are affected. Turning review on leaves published and turned-off policies as they are.

## External policies API

A read-only API for external tools and scanners, using a workspace API key: see [Get your policies in one call](help/api/README.md) for keys and examples, and [Running the API safely](api-keys.md) if you run the server.

## Company server commands

On a company server installed with `install.sh`, run maintenance commands with `sudo zentra`. See the [company server guides](server/README.md) for install, address changes, updates, and backups.

### Reset the Platform owner password

Manually issued password reset links are never created for the Platform owner. A Platform owner with a verified email address can still use **Forgot password?** when email recovery is available. When email recovery is unavailable, reset the password on the server:

```sh
sudo zentra reset-owner
```

It asks for the new password twice without showing it (at least 8 characters, at most 72 UTF-8 bytes), updates the Platform owner's password, ends all owner sessions and open links (including reset links, unverified confirmation links, pending invites, and queued emails), and writes an entry to the platform audit log without storing the password or email.

### Create a reset link for a regular user

```sh
sudo zentra reset-password user@company.com
```

This creates a one-time reset link that works once and expires in 1 hour. It refuses the Platform owner's address and points you to `sudo zentra reset-owner` instead. The link is printed once and never logged; only its hash is stored. Using the link ends all sessions for that account.

### Convert pictures uploaded earlier

```sh
sudo zentra convert-pictures
sudo zentra convert-pictures --convert
sudo zentra convert-pictures --delete-originals
```

Without options, it only lists what would change. `--convert` makes smaller copies without camera metadata and keeps the originals until you back up storage and run `--delete-originals` (add `--confirm-count <number>` when no terminal prompt is available).

### Inspect or save SMTP email settings

```sh
sudo zentra mail-relay
sudo zentra mail-relay set --provider other --label "Company SMTP" \
  --host mail.company.com --port 587 --tls starttls \
  --from-email zentra@company.com --from-name "Zentra" --username smtp-user
```

`mail-relay` shows saved email services, the active service, last send time, and any failure code without printing usernames, passwords, or API keys. `mail-relay set` validates the settings with the same rules as the app, asks for the SMTP password or API key without showing it, and stores it encrypted. It never accepts secrets as command-line options.

Currently `mail-relay set` accepts public SMTP hostnames on ports 465 (`implicit`), 587 (`starttls`), or 2525 (`starttls`). Open **Settings** in Zentra to send a test email before turning a service on.
