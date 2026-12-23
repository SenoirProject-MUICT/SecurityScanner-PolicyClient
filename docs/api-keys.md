# Workspace API keys

API keys let an external tool (a script, a CI job, a scanner) call the read-only external API of one workspace. The web client does not use them and its sign-in is unchanged: a key is **not** a user session, and a user session token is **not** accepted on external routes.

- A key belongs to one workspace and can only read that workspace.
- A key has scopes: `policies:read` (read the paginated policies list) or `scanner:policies:read` (the scanner's fetch-all endpoint). A scanner scope is **exclusive**: a key that holds it holds nothing else, so create a separate key for each purpose. The API refuses a mixed request (`422`) and so does the database.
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

`name` is 1–80 characters. `scopes` defaults to `["policies:read"]`. **Every key expires**: `expiresInDays` is 1–730 and defaults to **90** when you leave it out. `null`, `0`, a number above 730 or a non-number is a `422`; there are no keys that never expire. The database enforces the same rule (the column is `NOT NULL` and cannot be more than 731 days after creation), so no other code path can create one. A workspace can hold 25 active (not revoked, not expired) keys; the database enforces this, so simultaneous creates cannot exceed it (`409` when full).

The `201` response contains the key in `key` (and is sent with `Cache-Control: no-store`). Store it in your secret manager now:

```json
{ "id": "…", "workspaceId": "…", "name": "CI scanner", "prefix": "pdk_live_Qk3v",
  "scopes": ["policies:read"], "createdAt": "…", "expiresAt": "…", "lastUsedAt": null,
  "revokedAt": null, "createdBy": "…", "key": "pdk_live_Qk3v…" }
```

## Transport security: HTTPS only

A key is a bearer secret: anyone who can read one request can replay it. The API therefore **refuses a key sent over plain HTTP** (`400`, "API keys must be sent over HTTPS.") unless the connection comes from this computer itself (`127.0.0.1` or `::1`, for example a TLS proxy running beside the API). Nothing is looked up for a refused request.

- Put a TLS-terminating reverse proxy (or your platform's HTTPS endpoint) in front of the API and call it with `https://`. A proxy on the same machine as the API works as is.
- `pnpm start` with the network option serves the API over plain HTTP on your LAN, so keys are refused there (it prints a warning). Use a TLS proxy for external tools, or run them on the same computer.
- `POLICYDESK_API_KEY_REQUIRE_TLS=false` switches the check off. Do that only on a network you fully trust, or when TLS is terminated by a proxy on *another* machine; the API cannot see that and will otherwise refuse the proxy's plain-HTTP hop.

## Client address and proxy headers

Limits and logs use the address of the socket peer. `pnpm start` and `pnpm backend` run uvicorn with `--no-proxy-headers`, so a caller cannot choose its own address with `X-Forwarded-For`. If you run uvicorn another way, do not enable proxy headers for traffic that reaches the API directly; trust forwarded headers only from a proxy you operate that overwrites them (`--forwarded-allow-ips` set to that proxy's address, never `*`).

## Use a key

Send it as a bearer token to an external route of the workspace it belongs to:

```sh
curl -H "Authorization: Bearer $POLICY_DESK_API_KEY" "$API/<external route for the workspace>"
```

| Answer | Meaning |
| --- | --- |
| `401` | No key, a malformed key, or a key that is unknown, revoked or expired (one identical message, on purpose). Carries `WWW-Authenticate: Bearer`. |
| `400` | The key was sent over plain HTTP from another machine (see above). |
| `403` | The key is valid but lacks the scope the route needs, or belongs to a different workspace than the one in the URL. |
| `429` | This exact key was rejected too many times from your address recently (for example a revoked or expired key that is still being sent). Wait for `Retry-After` seconds. Failures are counted per address **and** key, so a valid key is never slowed, even behind a shared proxy. Requests that arrive together with the same key share one lookup, and every failure among them counts. |
| `429`, `Retry-After: 1`, "The API is busy" | More key lookups than `POLICYDESK_API_KEY_MAX_CONCURRENT_LOOKUPS` (default 16) were running at once. Retry in a moment. This bounds what a flood of invented keys can cost the database; during such a flood it can also turn a valid key away for a second. |

`lastUsedAt` is updated at most once every 5 minutes per key.

## Scanner endpoint: every policy in one call

`GET /api/v1/scanner/policies` with a `scanner:policies:read` key returns **every** `active` and `inactive` policy of the key's workspace in one response, ordered by `id` (drafts, pending and rejected are never returned). Each policy has `enabled` (true when `status` is `active` and `asOf` falls inside `effectiveFrom`–`effectiveUntil`, both inclusive). A key already belongs to one workspace, so no workspace ID is sent: the workspace is the key's own, and a `workspace_id` in the query string or a header is ignored. The longer `GET /api/v1/workspaces/{workspace_id}/scanner/policies` is still supported and returns the same body and `ETag` (a workspace ID that is not the key's own is refused with `403`); both addresses share one per-key limit.

- Each policy has `severity` (`low`, `medium` or `high`; how serious it is if the policy is broken). It is part of `contentHash`, so ETags change once after the upgrade that adds it. The paginated list returns it too and accepts `?severity=`; this endpoint has no severity filter.
- `?on=YYYY-MM-DD` sets the date `enabled` is evaluated for (default: UTC today).
- `?enabled=true` returns **only** the policies whose `enabled` is true, and the response `count`, `contentHash` and `ETag` describe that filtered list. `?enabled=false` is refused with `422`: there is no "only disabled" mode; omit `enabled` to get the unfiltered list (the default, unchanged).
- `ETag` is weak (`W/"<contentHash>"`), and `If-None-Match` returns `304` with no body when the content is unchanged (checked after the key). The `ETag` covers the returned list, so a tag from the unfiltered list never gives a `304` for a filtered list that differs, and vice versa. An `ETag` from one address is valid on the other.
- Size limits apply to the **whole workspace** read, not to the filtered list: a workspace with more than 5,000 policies, or a response over 1.5 MiB, gets `413` even when `enabled=true` would return fewer policies. Use the paginated list for such a workspace. Requests are limited to 30 per key per minute across both addresses (`429` with `Retry-After`).
- The API key must be a `scanner:policies:read` key (`401` for a bad key, `403` for the wrong scope; on the longer address also `403` for another workspace).

## List keys

`GET /api/v1/api-keys?workspace_id=…` returns one page of the workspace's keys (newest first; `limit` 1–200, default 100, and `offset`; a page shorter than `limit` is the last) with `prefix`, `scopes`, `createdAt`, `lastUsedAt`, `expiresAt` and `revokedAt`. It never returns the key or its hash.

## Rotate a key

There is no "edit the secret" step, by design. Because every key expires, plan rotation before the date in `expiresAt` (default: every 90 days). Rotate with an overlap so nothing breaks:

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
- `POLICYDESK_API_KEY_REQUESTS_PER_MINUTE` (default 120) and `POLICYDESK_SCANNER_POLICY_REQUESTS_PER_MINUTE` (default 30) are how many requests one key may make per minute on the paginated list and on the scanner endpoint (separate counters, `429` with `Retry-After` over the limit). The window slides: a request stops counting 60 seconds after it was made, so a `429` clears within a minute. A request that was refused before it did any work does not count: a bad, revoked or expired key, a key without the scope (`403`), a status a key may not read (`403`) and invalid parameters (`422`). Everything after that counts, including `200`, `304`, `413` (a workspace too large for one response) and `5xx`, because that request already read the policies. A workspace that stays over the size limit therefore gets `413` until the key has used its allowance, then `429` until older requests leave the 60-second window; use the paginated endpoint for such a workspace. The counters live in the API process's memory, so with several workers the limit is multiplied.
- Each successful key request writes one log line (`API key request … key_id=… workspace_id=… route=… status=… policy_count=…`), never the key or its hash.
- Not done yet (follow-ups): a durable usage record, a settings screen for managing keys, and an audit-log entry per key event.

## Policies API guide

The two endpoints a key can call, with curl examples, every response field and every error answer, are in [Policies API](policies-api.md).
