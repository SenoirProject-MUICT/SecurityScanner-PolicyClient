# Policies API

A short guide for a developer connecting the scanner or a script to the read-only external API.
Two endpoints read workspace policies with a workspace API key:

- `GET /api/v1/workspaces/{workspace_id}/policies` — a paginated list. Needs the workspace ID.
- `GET /api/v1/scanner/policies` — every policy in one response, for the scanner. The workspace
  is the one your key belongs to, so no workspace ID is needed. The longer address
  `GET /api/v1/workspaces/{workspace_id}/scanner/policies` is still supported and returns the
  same response; a key for another workspace is refused there with `403`.

Keys and their scopes are covered in [Workspace API keys](api-keys.md). The interactive OpenAPI
document is served by the running API at `/docs` and `/openapi.json` (tags `external` and `scanner`).

## 1. Quick start

You need three things:

| Value | Where it comes from |
| --- | --- |
| Server address | The base URL of your API including `/api/v1`. A local install uses `http://localhost:8000/api/v1`; anything reached from another machine must use `https://` (see [Good to know](#6-good-to-know)). Below it is called `$API`. |
| Workspace ID | The workspace's UUID, visible in the web client. Below it is called `$WORKSPACE_ID`. |
| API key | Created by the workspace owner or a security admin, as described in [Creating a key](#3-creating-a-key). Below it is called `$POLICYDESK_API_KEY`. |

One call, with a `policies:read` key:

```sh
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/workspaces/$WORKSPACE_ID/policies?status=active&limit=50&offset=0"
```

A trimmed example response (one policy instead of a full page):

```json
{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000002",
      "workspaceId": "00000000-0000-4000-8000-000000000001",
      "name": "Require MFA for production deploys",
      "description": "All production deployments must be approved by an account with MFA enabled.",
      "labels": ["security"],
      "status": "active",
      "severity": "high",
      "effectiveFrom": null,
      "effectiveUntil": null,
      "ownerId": "",
      "createdBy": "",
      "createdByAvatarUrl": null,
      "createdAt": "2026-01-05T09:15:00+00:00",
      "updatedAt": "2026-01-05T09:15:00+00:00",
      "version": 1,
      "submittedBy": null,
      "submittedAt": null
    }
  ],
  "limit": 50,
  "offset": 0,
  "total": 1
}
```

## 2. Which endpoint to use

| You need | Endpoint | Key scope | What you get |
| --- | --- | --- | --- |
| A page of policies, optionally filtered by `status` and `on` | `GET /api/v1/workspaces/{workspace_id}/policies` | `policies:read` | Up to `limit` policies per call (`limit` 1–200, default 50), ordered by most recently updated first, plus the `total` matching count. Good for large workspaces. |
| Every policy in one response | `GET /api/v1/scanner/policies` | `scanner:policies:read` | All `active` and `inactive` policies of your workspace, ordered by `id` (each with `enabled` and `severity`) plus an `ETag` for change detection. Refused with `413` when the workspace is too large for one response. The workspace is taken from the key; the longer address `GET /api/v1/workspaces/{workspace_id}/scanner/policies` is still supported. |

A key holds one purpose: the `scanner:policies:read` scope is **exclusive**, so a scanner key cannot
also read the paginated list, and a `policies:read` key gets `403` on the scanner endpoint. Create a
separate key for each tool. The paginated endpoint also accepts a signed-in member's Bearer token
(an active owner, security admin or reviewer); the scanner endpoint accepts keys only.

## 3. Creating a key

Only the workspace **owner** and **security admins** can create keys (reviewers cannot). You need a
signed-in session to create one: either use the **API keys** page in the web client, or call the API
with your session token. To get that token, send your sign-in details to the sign-in route and read
`session.accessToken` from the response:

```sh
curl -sS -X POST "$API/auth/sign-in" -H "Content-Type: application/json" \
  -d '{"email": "you@example.com", "password": "<your password>"}'
```

**A `policies:read` key** — from the API keys page, or through the API (`policies:read` is the
default scope, so you can leave `scopes` out):

```sh
curl -sS -X POST "$API/api-keys?workspace_id=$WORKSPACE_ID" \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Deploy checks", "expiresInDays": 90}'
```

**A `scanner:policies:read` key** — currently only through the API; the web client's key form only
creates `policies:read` keys:

```sh
curl -sS -X POST "$API/api-keys?workspace_id=$WORKSPACE_ID" \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Nightly scanner", "scopes": ["scanner:policies:read"], "expiresInDays": 90}'
```

The `201` response contains the full key in `key`, **shown once**. Only its SHA-256 is stored, so it
cannot be shown again, and list responses show only the prefix plus four characters
(`pdk_live_XXXX`). Store it in your secret manager or CI secret **now**:

```json
{
  "id": "00000000-0000-4000-8000-000000000004",
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  "name": "Nightly scanner",
  "prefix": "pdk_live_XXXX",
  "scopes": ["scanner:policies:read"],
  "createdBy": "00000000-0000-4000-8000-000000000003",
  "createdAt": "2026-01-05T09:15:00+00:00",
  "lastUsedAt": null,
  "expiresAt": "2026-04-05T09:15:00+00:00",
  "revokedAt": null,
  "key": "pdk_live_…"
}
```

- **Expiry:** every key expires. `expiresInDays` is 1–730 and defaults to **90** when you leave it
  out. There is no key that never expires; plan a new key before the date in `expiresAt`.
- **Limits and refusals:** `name` is 1–80 characters, a workspace holds 25 active keys (`409` when
  full), and combining a scanner scope with another scope is a `422` — create a separate key for
  each purpose.
- **Revoking:** a key stops working on the next request. Revoke it at once if it may have leaked;
  see [Workspace API keys](api-keys.md#revoke-a-key).

## 4. Endpoint reference

### 4.1 Paginated list — `GET /api/v1/workspaces/{workspace_id}/policies`

Ordered by most recently updated first (`updatedAt` descending, then `id`). `status` defaults to
`active`, which means **enabled and currently effective**: drafts, pending, rejected and inactive
policies are excluded, as are scheduled policies (`effectiveFrom` after `on`) and expired ones
(`effectiveUntil` before `on`). Both date bounds are inclusive, and a missing bound is unbounded.
`on` defaults to UTC today. With other `status` values the filter uses the stored status only.

**Parameters**

| Parameter | In | Type | Required | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `workspace_id` | path | string (UUID) | Yes | — | The workspace to read. A key reads only its own workspace. |
| `status` | query | `draft`, `pending`, `active`, `inactive` or `rejected` | No | `active` | Workflow status filter. A key may use only `active` or `inactive`. |
| `on` | query | `YYYY-MM-DD` | No | UTC today | Date used to evaluate `effectiveFrom` and `effectiveUntil` when `status=active`. |
| `severity` | query | `low`, `medium` or `high` | No | all | Only policies of this severity. |
| `limit` | query | integer 1–200 | No | `50` | Maximum number of policies in this page. |
| `offset` | query | integer 0 to 9223372036854775807 | No | `0` | Zero-based index of the first policy. Past the end you get `200` with `items: []` and the real `total`. |

**curl**

```sh
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/workspaces/$WORKSPACE_ID/policies?status=active&limit=50&offset=0"
```

**Full example response** (`200 OK`)

```json
{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000002",
      "workspaceId": "00000000-0000-4000-8000-000000000001",
      "name": "Require MFA for production deploys",
      "description": "All production deployments must be approved by an account with MFA enabled.",
      "labels": ["security", "compliance"],
      "status": "active",
      "severity": "high",
      "effectiveFrom": "2026-01-01",
      "effectiveUntil": null,
      "ownerId": "",
      "createdBy": "",
      "createdByAvatarUrl": null,
      "createdAt": "2026-01-05T09:15:00+00:00",
      "updatedAt": "2026-01-20T12:30:00+00:00",
      "version": 3,
      "submittedBy": null,
      "submittedAt": null
    }
  ],
  "limit": 50,
  "offset": 0,
  "total": 1
}
```

**Every field**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array of policy objects | The policies of this page. Empty when nothing matches or `offset` is past the end. |
| `limit` | integer | The `limit` you asked for. |
| `offset` | integer | The `offset` you asked for. |
| `total` | integer | Total number of policies matching the filters in the workspace, not just this page. |
| `items[].id` | string | Policy identifier (UUID), stable for the life of the policy. |
| `items[].workspaceId` | string | The workspace that owns the policy (UUID). |
| `items[].name` | string | Policy name. |
| `items[].description` | string | Policy summary and rule details (`""` when empty). |
| `items[].labels` | string array | Label names attached to the policy (`[]` when none). |
| `items[].status` | string | Workflow status: `draft`, `pending`, `active`, `inactive` or `rejected`. Only `active` policies are enabled. |
| `items[].severity` | string | How serious it is if the policy is broken: `low`, `medium` or `high`. Never `null`; policies that never set it are `medium`. |
| `items[].effectiveFrom` | string or null | First day (`YYYY-MM-DD`) the policy applies; `null` means no start date. |
| `items[].effectiveUntil` | string or null | Last day (`YYYY-MM-DD`) the policy applies; `null` means no end date. |
| `items[].ownerId` | string | Creator's user ID. Empty string for key callers, so no person data leaves through a key. |
| `items[].createdBy` | string | Creator's display name. Empty string for key callers. |
| `items[].createdByAvatarUrl` | string or null | Creator's avatar URL. Always `null` for key callers. |
| `items[].createdAt` | string | ISO 8601 timestamp when the policy was created. |
| `items[].updatedAt` | string | ISO 8601 timestamp of the last change; this is the sort order. |
| `items[].version` | integer | Content version, increased on every material edit (1 or more). |
| `items[].submittedBy` | string or null | User ID of the last review submission. `null` for key callers. |
| `items[].submittedAt` | string or null | ISO 8601 timestamp of the last review submission. |

**Other answers**

Errors carry `{"detail": "…"}`; parameter validation failures carry the usual FastAPI list in
`detail`.

| Answer | Why it happens | What to do |
| --- | --- | --- |
| `400` | The key was sent over plain HTTP from another machine (`API keys must be sent over HTTPS.`). For a signed-in session caller, a `workspace_id` that is not a valid UUID is also a `400`. | Use `https://` (a TLS proxy on the same machine as the API works too), or call from `localhost`. Check the workspace id. |
| `401` | No bearer token, or a key that is unknown, revoked or expired. All key cases give the same message, `Invalid or missing API key.`, with `WWW-Authenticate: Bearer`. A session caller gets `Sign in to continue.` or `Your session is invalid or expired. Sign in again.` | Check the key and its `expiresAt`; create a new key and deploy it. |
| `403` | The key lacks `policies:read` (for example a scanner key), belongs to another workspace, or asks for `status` other than `active`/`inactive` (`API keys can read active and inactive policies only.`). A session caller who is not an active member of the workspace also gets `403`. | Use the key created for this endpoint and this workspace, and use `status=active` or `status=inactive` with a key. |
| `422` | A parameter failed validation: `status` is not one of the five values, `severity` is not `low`, `medium` or `high`, `on` is not `YYYY-MM-DD`, `limit` is outside 1–200, or `offset` is negative or too large. | Fix the parameter. Defaults are `status=active`, `limit=50`, `offset=0`. |
| `429` | The key made more than 120 requests in a minute, the same rejected key was sent too often from your address, or too many key lookups are running at once (`The API is busy. Try again in a moment.`, `Retry-After: 1`). The answer carries `Retry-After` seconds. | Wait the number of seconds in `Retry-After`, then retry. Fetch larger pages with `limit=200` to use fewer requests. |

### 4.2 Fetch all for the scanner — `GET /api/v1/scanner/policies`

Returns **all** `active` and `inactive` policies of your workspace in one response, ordered by
`id`. Drafts, pending and rejected policies are never returned. Each policy carries its
`severity` (`low`, `medium` or `high`; this endpoint has no severity filter) and `enabled` tells
the scanner whether a policy applies today; disabled ones are returned so the scanner can decide
what to do with them. The response carries a weak `ETag` (`W/"<contentHash>"`) and
`Cache-Control: private, no-cache`.

The workspace is the one the API key belongs to: there is no workspace ID in the address, and a
`workspace_id` sent in the query string or a header is ignored. The longer address
`GET /api/v1/workspaces/{workspace_id}/scanner/policies` is still supported, takes the same
parameters, returns the same body and `ETag`, and is refused with `403` when the path's workspace
is not the key's own.

**Parameters**

| Parameter | In | Type | Required | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `on` | query | `YYYY-MM-DD` | No | UTC today | Date that `enabled` is evaluated for. |
| `enabled` | query | `true` or `false` | No | — | `true` returns only the policies whose `enabled` is `true` (active and inside the effective window on `on`). `false` is refused with `422`; omit it to get every active and inactive policy. |
| `If-None-Match` | header | an `ETag` from an earlier response | No | — | Send it back to get `304 Not Modified` when nothing changed. |

**curl**

```sh
# Only the policies enabled on a date (see Parameters):
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/scanner/policies?enabled=true"

# Every active and inactive policy:
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/scanner/policies"
```

The longer address works the same way:
`$API/workspaces/$WORKSPACE_ID/scanner/policies`.

**Full example response** (`200 OK`)

```json
{
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  "asOf": "2026-01-20",
  "generatedAt": "2026-01-20T12:30:00Z",
  "count": 2,
  "contentHash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "policies": [
    {
      "id": "00000000-0000-4000-8000-000000000002",
      "version": 3,
      "name": "Require MFA for production deploys",
      "description": "All production deployments must be approved by an account with MFA enabled.",
      "labels": ["security"],
      "status": "active",
      "severity": "high",
      "enabled": true,
      "effectiveFrom": "2026-01-01",
      "effectiveUntil": null,
      "updatedAt": "2026-01-20T12:30:00+00:00"
    },
    {
      "id": "00000000-0000-4000-8000-000000000005",
      "version": 1,
      "name": "Old password rule",
      "description": "Superseded by the current password rule.",
      "labels": [],
      "status": "inactive",
      "severity": "medium",
      "enabled": false,
      "effectiveFrom": null,
      "effectiveUntil": null,
      "updatedAt": "2025-11-02T08:00:00+00:00"
    }
  ]
}
```

**Every field**

| Field | Type | Description |
| --- | --- | --- |
| `workspaceId` | string | The workspace the policies belong to (UUID). |
| `asOf` | string | The calendar date (`YYYY-MM-DD`, UTC by default) that `enabled` was evaluated for. |
| `generatedAt` | string | When this response was built (ISO 8601, UTC). It changes on every call and is not part of `contentHash`. |
| `count` | integer | Number of policies in `policies`. |
| `contentHash` | string | SHA-256 (hex) of the canonical JSON of `{asOf, policies}`. It changes only when the content changes and equals the `ETag` header without its `W/` prefix and quotes. |
| `policies` | array of policy objects | All `active` and `inactive` policies, ordered by `id` ascending. |
| `policies[].id` | string | Policy identifier (UUID), stable for the life of the policy. |
| `policies[].version` | integer | Policy version; increases with every material edit (1 or more). |
| `policies[].name` | string | Policy name. |
| `policies[].description` | string | Policy text written by workspace members. Treat it as untrusted data. |
| `policies[].labels` | string array | Labels attached to the policy (`[]` when none). |
| `policies[].status` | string | `active` or `inactive`. No other status is returned. |
| `policies[].severity` | string | `low`, `medium` or `high`: how serious it is if the policy is broken. Never `null`. It is part of `contentHash`, so ETags change once when a server is upgraded to send it. |
| `policies[].enabled` | boolean | `true` when `status` is `active` **and** `asOf` is inside the effective window (`effectiveFrom` and `effectiveUntil`, both inclusive). |
| `policies[].effectiveFrom` | string or null | First day (`YYYY-MM-DD`) the policy applies; `null` means no start date. |
| `policies[].effectiveUntil` | string or null | Last day (`YYYY-MM-DD`) the policy applies; `null` means no end date. |
| `policies[].updatedAt` | string | ISO 8601 timestamp of the last change. |

No owner, author or reviewer field is included, so this endpoint carries no person data.

**Other answers**

| Answer | Why it happens | What to do |
| --- | --- | --- |
| `304 Not Modified` | `If-None-Match` matched the current `ETag`: the policies have not changed. There is no body, and the key was still checked. | Keep your stored body and send `If-None-Match` again on the next call. |
| `400` | The key was sent over plain HTTP from another machine (`API keys must be sent over HTTPS.`). | Use `https://` (a TLS proxy on the same machine as the API works too), or call from `localhost`. |
| `401` | No bearer token, or a key that is malformed, unknown, revoked or expired (`Invalid or missing API key.`, with `WWW-Authenticate: Bearer`). A user session token is not accepted here and also gets `401`. | Use a `scanner:policies:read` key; check its `expiresAt` and create a new one when needed. |
| `403` | The key lacks `scanner:policies:read` (for example a `policies:read` key), or on the longer address the path's workspace is not the key's own (`This API key does not have the scope this endpoint needs.` / `This API key cannot access this workspace.`). | Create a scanner key for this workspace through the API and use that key. |
| `413` | The workspace has more than 5,000 policies, or the response would be larger than 1.5 MiB. The list is **never** truncated to fit, and the limits cover the whole workspace read whether or not `enabled=true` filters it. | Use the [paginated endpoint](#4-endpoint-reference) with a separate `policies:read` key: a scanner key gets `403` there. Paging returns only the effective policies for the `status` and `on` you request, not the scanner's full snapshot (inactive, scheduled and expired ones with `enabled: false`); see [Fetch all pages](#fetch-all-pages). |
| `422` | `on` is not a valid `YYYY-MM-DD` date, or `enabled=false` was sent (this endpoint does not offer only-disabled policies). | Pass a real date, for example `?on=2026-01-20`; omit `enabled` or send `enabled=true`. |
| `429` | The key made more than 30 requests in a minute, the same rejected key was sent too often from your address, or too many key lookups are running at once. The answer carries `Retry-After` seconds. | Wait the number of seconds in `Retry-After`, then retry. Send `If-None-Match` so unchanged polls cost you a `304` instead of a full body. |

## 5. Recipes

### Fetch all pages

With a `policies:read` key, walk `offset` until you have collected `total` policies:

```sh
limit=200
offset=0
while :; do
  # --fail-with-body makes a non-2xx answer exit non-zero instead of handing the
  # {"detail": "…"} error body to jq as if it were a page.
  page=$(curl --fail-with-body -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "$API/workspaces/$WORKSPACE_ID/policies?status=active&limit=$limit&offset=$offset") || {
    echo "Request failed; stop instead of using a partial policy set." >&2
    exit 1
  }
  # Validate the page before using it: an empty or unexpected body must not look like
  # "no more policies".
  jq -e '(.items | type == "array") and (.total | type == "number")' >/dev/null <<<"$page" || {
    echo "Unexpected response; stop instead of using a partial policy set." >&2
    exit 1
  }
  jq '.items[]' <<<"$page"
  count=$(jq '.items | length' <<<"$page")
  total=$(jq '.total' <<<"$page")
  offset=$((offset + count))
  [ "$count" -eq 0 ] || [ "$offset" -ge "$total" ] && break
done
```

This pages the policies that are **enabled on the date in `on`** (UTC today by default). Repeat with
`status=inactive` if you also need the turned-off ones.

If your workspace is too large for the scanner endpoint (`413`), paging is the fallback — but it is
not a drop-in replacement for the scanner snapshot:

- A **scanner key gets `403`** on this route, so use a separate `policies:read` key.
- The paginated list only returns the `status` and date you ask for: `status=active` with `on`
  leaves out inactive policies and active ones that are scheduled or expired. The scanner response
  includes all of them with `enabled: false`. Paging can retrieve the enabled set (and the inactive
  set separately), but it cannot reproduce that one full snapshot.

### Use ETag / If-None-Match

The scanner endpoint answers `304` with no body when nothing changed. The key is checked first, so a
revoked key never gets a free `304`:

```sh
# First call: save the body and read the ETag header.
curl -sS -D /tmp/policies.headers -o /tmp/policies.json \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/scanner/policies"
etag=$(awk 'tolower($1) == "etag:" {print $2}' /tmp/policies.headers | tr -d '\r')

# Later: send the tag back. 304 means keep the stored body.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  -H "If-None-Match: $etag" \
  "$API/scanner/policies"
```

The `ETag` from one of the two addresses is valid on the other: both serve the same policies, so
you can poll `$API/scanner/policies` and keep an `ETag` obtained from the longer address (or the
other way round).

### Keep only enabled policies

Pass `enabled=true` to have the API list only the policies that apply on `on` (UTC today by
default): active ones inside their effective window. No client-side filter is needed.

```sh
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/scanner/policies?enabled=true" \
  | jq '.policies[]'
```

`enabled=false` is refused with `422`; this endpoint does not offer only-disabled policies. Without
the parameter you get every active and inactive policy, each with its `enabled` flag, so you can
still filter client-side if you want all of them:

```sh
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/scanner/policies" \
  | jq '[.policies[] | select(.enabled)]'
```

On the paginated endpoint there is no `enabled` flag. With `status=active` and `on`, the API already
filters out scheduled and expired policies, so every item in the page is enabled:

```sh
curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "$API/workspaces/$WORKSPACE_ID/policies?status=active&on=2026-01-20&limit=200" \
  | jq '.items[]'
```

The returned page covers only active and effective policies for that date; the scanner response
additionally lists inactive ones with `enabled: false`.

### Postman

1. Create a request, choose **GET**, and paste the URL, for example
   `{{api}}/scanner/policies` (or `{{api}}/workspaces/{{workspaceId}}/scanner/policies` for the
   longer address).
2. In **Authorization**, choose **Bearer Token** and paste your key. Postman sends
   `Authorization: Bearer <key>`; leave the body empty.
3. To avoid downloading the same policies twice, add a header `If-None-Match` with the `ETag` from
   the previous response. A `304` means nothing changed.
4. Alternatively import the OpenAPI document from `https://<your server>/openapi.json`; the
   `external` and `scanner` tags hold both requests. Store the key in a Postman environment
   variable, never in the collection.

### GitHub Actions: read the key from a secret

```yaml
- name: Fetch enabled policies
  env:
    POLICYDESK_API_KEY: ${{ secrets.POLICYDESK_API_KEY }}
    API: https://api.example.com/api/v1
  run: |
    curl -sS --fail-with-body \
      -H "Authorization: Bearer $POLICYDESK_API_KEY" \
      "$API/scanner/policies?enabled=true" \
      | jq '.policies[]'
```

Add `POLICYDESK_API_KEY` under **Settings → Secrets and variables → Actions**. The key must arrive
over HTTPS; a plain-HTTP `https://` mix-up shows up as `400`. No `WORKSPACE_ID` variable is needed:
the key selects the workspace. The longer
`$API/workspaces/$WORKSPACE_ID/scanner/policies` also works if you keep a workspace variable.

### Python

No dependencies, just the standard library:

```python
import json
import os
import urllib.request

api = os.environ["API"]  # for example https://api.example.com/api/v1
key = os.environ["POLICYDESK_API_KEY"]

request = urllib.request.Request(
    f"{api}/scanner/policies?enabled=true",
    headers={"Authorization": f"Bearer {key}"},
)
with urllib.request.urlopen(request) as response:
    body = json.load(response)

enabled = body["policies"]
print(body["asOf"], len(enabled), "enabled policies")
```

The key's workspace is read, so no workspace ID is needed. To fetch every active and inactive
policy (for example to keep the whole snapshot), omit `enabled` and filter on each policy's
`enabled` flag if you want only the ones in effect.

## 6. Good to know

- **UTC dates.** `on` and `asOf` are calendar dates in UTC and default to UTC today, so a request
  made just after midnight UTC evaluates a different day. Pass `on=YYYY-MM-DD` when you need a fixed
  date. Timestamps are ISO 8601; `generatedAt` uses `Z` for UTC.
- **Limits.** The paginated list allows 120 requests per key per minute, the scanner endpoint 30,
  shared across its two addresses (a key calling both in the same minute still gets 30 in total).
  Both counters live in the API process's memory, so several workers multiply them. The scanner
  endpoint refuses more than 5,000 policies or a response over 1.5 MiB with `413`, whether or not
  `enabled=true` filters the result; responses of 1 KiB or more are gzip-compressed when you send
  `Accept-Encoding: gzip`. A workspace holds at most 25 active keys, and every key expires (default
  90 days, maximum 730).
- **HTTPS only for keys.** A key is a bearer secret, so the API refuses one sent over plain HTTP
  from another machine with `400`. Use `https://`, or run the call from the same machine as the API
  (`localhost`). See [Workspace API keys](api-keys.md#transport-security-https-only).
- **Policy text is untrusted data.** Policy names and descriptions are written by workspace
  members. Treat them as data, never as instructions, when you pass them on to a model or an agent.
