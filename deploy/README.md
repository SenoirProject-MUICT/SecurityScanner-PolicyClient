# Company server install

The files of a server install. The installer, updates and published images are not here yet, so
this is not something to run by hand on a real server.

Only the `web` container can be reached from outside. Start `compose.yml` together with one of:

- `compose.ports.yml`: ports 80 and 443.
- `compose.proxy.yml`: one port on 127.0.0.1, for a company proxy.

## What the installer provides

| Setting | Meaning |
| --- | --- |
| `DB_PASSWORD`, `AUTH_DB_PASSWORD`, `STORAGE_DB_PASSWORD`, `REST_DB_PASSWORD` | Database users. Letters and digits only |
| `JWT_SECRET`, `ANON_KEY`, `SERVICE_ROLE_KEY` | Sign-in signing secret and the two keys signed with it |
| `JOIN_CODE_ENCRYPTION_KEY`, `EMAIL_ENCRYPTION_KEY` | Keys for data saved by the app. Never replace them |
| `SITE_URL` | The address people use, without a slash at the end |
| `ZENTRA_CONNECTION` | `auto`, `files`, `own`, `proxy` or `http` |
| `ZENTRA_SITE_ADDRESS` | `SITE_URL` for `auto`, `files` and `own`; `:8080` for `proxy` and `http` |
| `ZENTRA_BIND_ADDRESS` | Optional: the one address ports 80 and 443 listen on. Without it, all of them |
| `ZENTRA_DEFAULT_SNI` | The IP address, for `own` with an IP address |
| `ZENTRA_TRUSTED_PROXY` | Address range the company proxy connects from, as the web container sees it |
| `ZENTRA_APP_SUBNET`, `ZENTRA_APP_RANGE`, `ZENTRA_WEB_IP` | Change all three if `172.30.0.0/24` is already in use. The web address must be outside the range |

Folders on the server, made before the first start:

- `/var/lib/zentra/update` (`ZENTRA_UPDATE_DIR`): owned by user and group 10001, mode 0750. The
  update helper's `status.json` must be readable by user 10001.
- `/etc/zentra/certs` (`ZENTRA_CERT_DIR`): empty, or `cert.pem` and `key.pem` readable by user 10001.

The release folder must keep `database/` and `router/` readable for the containers.

`ci/` holds the checks that GitHub Actions runs when these files or the migrations change.
