# Update Zentra on a company server

Company servers update from signed [GitHub releases](https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases), not from source branches.

## How server updates work

Each release contains a signed `release.json` manifest, `release.json.sigstore.json`, the pinned container image digests, the Compose files, and the database setup files. The server tools verify the signature and file checksums before using a release.

When the server update helper (`sudo zentra update`) is installed on your release, an update runs these steps:

1. Check and verify the newer signed release.
2. Pause Zentra so no changes happen during the update.
3. Save a backup before applying database changes.
4. Pull the pinned images and apply database migrations.
5. Start the new version and check its health.
6. Open Zentra again.

If verifying, migrating, or starting fails, the update helper puts the previous version back and reports what happened.

> [!NOTE]
> `sudo zentra update` is added by a separate server-helper release. Check `sudo zentra help` on your server to see which subcommands are installed in your version.

## Before and after an update

- Run `sudo zentra status` before updating and make sure every service is healthy.
- Confirm you have enough free disk space for the new images and a backup.
- Keep `/etc/zentra/secrets.env` unchanged. An update may add a missing key, never replace an existing one.
- After updating, check `sudo zentra status` and `sudo zentra logs api` if anything looks wrong.
- Never downgrade by editing `state.json` or running `install.sh` from a different version. The installer refuses version changes so data is not damaged.

For updating a local `pnpm start` installation instead, see [Update Zentra](../updating.md).
