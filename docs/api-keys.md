# Workspace API keys

API keys let an external tool (a script, a CI job, a scanner) call the read-only external API of one workspace. The web client does not use them and its sign-in is unchanged: a key is **not** a user session, and a user session token is **not** accepted on external routes.

- A key belongs to one workspace and can only read that workspace.
- A key has scopes. Today there is one: `policies:read`.
- The full key is shown **once**, when it is created. Only its SHA-256 is stored, so it cannot be shown again; lose it and you create a new one.
- Only the workspace **owner** and **security admins** can create, list and revoke keys. Reviewers cannot.

## Key format

```text
pdk_live_<43 characters of URL-safe base64>     e.g. pdk_live_Qk3v...  (32 random bytes)
```

The fixed `pdk_live_` prefix makes a leaked key easy to find with secret scanners (for example a GitHub secret-scanning custom pattern `pdk_live_[A-Za-z0-9_-]{43}`). Lists show only the prefix plus 4 characters of the secret (`pdk_live_Qk3v`) so you can tell keys apart.

## Create a key

You need a signed-in session (the same token the web client uses).

```sh
curl -X POST "$API/api/v1/api-keys?workspace_id=$WORKSPACE" \
  -H "Authorization: Bearer $SESSION_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "CI scanner", "scopes": ["policies:read"], "expiresInDays": 90}'
```

`name` is 1–80 characters. `scopes` defaults to `["policies:read"]`. `expiresInDays` (1–730) is optional; leave it out for a key that never expires. A workspace can hold 25 active (not revoked, not expired) keys; the database enforces this, so simultaneous creates cannot exceed it (`409` when full).

The `201` response contains the key in `key` (and is sent with `Cache-Control: no-store`). Store it in your secret manager now:

```json
{ "id": "…", "workspaceId": "…", "name": "CI scanner", "prefix": "pdk_live_Qk3v",
  "scopes": ["policies:read"], "createdAt": "…", "expiresAt": "…", "lastUsedAt": null,
  "revokedAt": null, "createdBy": "…", "key": "pdk_live_Qk3v…" }
```

## Use a key

Send it as a bearer token to an external route of the workspace it belongs to:

```sh
curl -H "Authorization: Bearer $POLICY_DESK_API_KEY" "$API/<external route for the workspace>"
```

| Answer | Meaning |
| --- | --- |
| `401` | No key, a malformed key, or a key that is unknown, revoked or expired (one identical message, on purpose). Carries `WWW-Authenticate: Bearer`. |
| `403` | The key is valid but lacks the scope the route needs, or belongs to a different workspace than the one in the URL. |
| `429` | Too many invalid keys from your address recently. Wait for `Retry-After` seconds. Valid keys are never counted. |

`lastUsedAt` is updated at most once every 5 minutes per key.

## List keys

`GET /api/v1/api-keys?workspace_id=…` returns the workspace's keys (newest first) with `prefix`, `scopes`, `createdAt`, `lastUsedAt`, `expiresAt` and `revokedAt`. It never returns the key or its hash.

## Rotate a key

There is no "edit the secret" step, by design. Rotate with an overlap so nothing breaks:

1. Create a new key with the same scopes.
2. Deploy the new key to the tool, and check that it works (its `lastUsedAt` fills in).
3. Revoke the old key.

## Revoke a key

```sh
curl -X POST "$API/api/v1/api-keys/$KEY_ID/revoke?workspace_id=$WORKSPACE" \
  -H "Authorization: Bearer $SESSION_TOKEN"
```

The key stops working on the very next request, with no cache to wait out. Revoking again changes nothing, and the revoked row stays in the list as an audit trail. Revoke a key at once if it may have leaked.

## Operations notes

- `POLICYDESK_API_KEY_FAILURES_PER_KEY` (default 60) is how many times the same rejected key may be sent from one client address in the rate-limit window (`POLICYDESK_RATE_LIMIT_WINDOW_SECONDS`, 15 minutes) before it gets `429`. A valid key is never counted. Like the sign-in limits, the counters live in the API process's memory.
- The table `public.api_keys` has row level security on, no policies, and no privileges for `anon` or `authenticated`: only the API's service role can read it, so `key_hash` is never reachable from a browser or the data API.
- Not done yet (follow-ups): a per-key request rate limit for valid keys, a settings screen for managing keys, and an audit-log entry per key event.
