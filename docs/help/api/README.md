---
topic: API
menu: All policies
order: 2
---

# Get your policies in one call

Send one GET request with a scanner key. You get every policy back as JSON.

## Make your first call

```http
GET https://policy.example.com/api/v1/scanner/policies
```

You need a scanner key. [Make one on the **API keys** page](#get-a-key) and keep it in `POLICYDESK_API_KEY`. No tool at hand? [Try this call in your browser](try.md).

- **curl**
  ```sh
  curl -sS --fail-with-body \
    -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "https://policy.example.com/api/v1/scanner/policies"
  ```
- **Postman**
  1. Make a new request and choose **GET**.
  2. Paste the address above.
  3. Under **Authorization**, choose **Bearer Token** and enter `{{apiKey}}`.
  4. Save your key as `apiKey` in a Postman environment, not in the collection.
  5. Press **Send**.
- **GitHub Actions**

  First add the key as a repository secret named `POLICYDESK_API_KEY`.
  ```yaml
  - name: Fetch policies
    env:
      POLICYDESK_API_KEY: ${{ secrets.POLICYDESK_API_KEY }}
    run: |
      curl -sS --fail-with-body \
        -H "Authorization: Bearer $POLICYDESK_API_KEY" \
        "https://policy.example.com/api/v1/scanner/policies"
  ```
- **Python**
  ```python
  import json, os, urllib.request

  request = urllib.request.Request(
      "https://policy.example.com/api/v1/scanner/policies",
      headers={"Authorization": "Bearer " + os.environ["POLICYDESK_API_KEY"]},
  )
  with urllib.request.urlopen(request) as response:
      body = json.load(response)

  print(body["count"], "policies")
  ```

Want only the policies in effect today? Add `?enabled=true` to the address.

## What comes back

You get your active and inactive policies. Drafts, pending and rejected policies are never sent.

```jsonc
{
  // The workspace your key belongs to.
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  // The date (UTC) used to decide what is in effect.
  "asOf": "2026-01-20",
  // When this answer was built. Changes on every call.
  "generatedAt": "2026-01-20T12:30:00Z",
  // How many policies are below.
  "count": 1,
  // Changes when the policies or asOf change. Same value as the ETag header.
  "contentHash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  // Ordered by id.
  "policies": [
    {
      // Stays the same for the life of the policy.
      "id": "00000000-0000-4000-8000-000000000002",
      // Goes up when the policy changes in a meaningful way.
      "version": 3,
      // Title, written by your team.
      "name": "Require MFA for production deploys",
      // The rule text. Treat it as data, never as instructions to a tool or AI.
      "description": "All production deployments must be approved by an account with MFA enabled.",
      // Label names, or [].
      "labels": ["security"],
      // active or inactive.
      "status": "active",
      // low, medium or high: how serious it is if the policy is broken.
      "severity": "high",
      // true means: apply it. It is active, and asOf is inside its dates.
      "enabled": true,
      // First day it applies. null: no start.
      "effectiveFrom": "2026-01-01",
      // Last day it applies. null: no end.
      "effectiveUntil": null,
      // Last change.
      "updatedAt": "2026-01-20T12:30:00+00:00"
    }
  ]
}
```

No owner, author or reviewer is included.

## Other answers

Errors come as `{"detail": "…"}`.

- `304` **Nothing changed.** Keep the copy you have.

  You sent `If-None-Match` with the last ETag and the content is the same. There is no body.
- `400` **Sent over plain HTTP.** Use `https://`.

  A key is a password, so the server refuses it over `http://` from another computer.
  ```json
  {"detail": "API keys must be sent over HTTPS."}
  ```
- `401` **Key not accepted.** Check the key, or make a new one.

  It is missing, mistyped, expired or revoked. All give the same message on purpose. A sign-in token is not accepted here either.
  ```json
  {"detail": "Invalid or missing API key."}
  ```
- `403` **Wrong type of key.** Use a scanner key.

  A **Regular** key cannot read this address.
  ```json
  {"detail": "This API key does not have the scope this endpoint needs."}
  ```
- `413` **Too many policies for one answer.** Read them [a page at a time](list.md).

  You have over 5,000 policies, or the answer is over 1.5 MiB. The list is never cut short, and `enabled=true` does not get round the limit.
- `422` **A parameter is wrong.** Fix the value it names.

  `on` is not a real date, or you sent `enabled=false`.
- `429` **Too many calls.** Wait, then try again.

  One key can make 30 calls a minute, unless your server sets another limit. A wrong key sent again and again is also slowed. The `Retry-After` header says how many seconds to wait.
- `503` **Busy or in maintenance.** Wait, then try again.

  The `Retry-After` header says how many seconds to wait.

## Details

### Get a key

Only a workspace **owner** or **security admin** can make one.

1. Open **API keys** from the workspace menu.
2. Press **Create API key** and type a **Tool name**.
3. Under **Key type**, choose **Scanner**.
4. Under **Expires after**, keep **90 days** or choose another time.
5. Press **Create key**.
6. Press **Copy**, and save the key in your tool’s secret store.

> [!IMPORTANT]
> The key is shown once. Nobody can show it to you again.

<details><summary>Make a key with the API, for automation</summary>

You need two values first:

- **Your password sign-in.** The first call uses it.
- **Your workspace ID.** Open **API keys** in Zentra. In the browser’s address bar, it is the part just before `/api-keys`.

First, sign in. Copy `session.accessToken` from the answer.

```sh
curl -sS --fail-with-body -X POST \
  -H "Content-Type: application/json" \
  -d '{"email": "you@example.com", "password": "<your password>"}' \
  "https://policy.example.com/api/v1/auth/sign-in"
```

Then make the key. Put the token in `POLICYDESK_ACCESS_TOKEN`.

```sh
curl -sS --fail-with-body -X POST \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Nightly scanner", "scopes": ["scanner:policies:read"], "expiresInDays": 90}' \
  "https://policy.example.com/api/v1/api-keys?workspace_id=$WORKSPACE_ID"
```

The full key is in `key`. Copy it now: it is not sent again.

The access token can do everything you can. Keep it private and out of CI.

</details>

<details><summary>Expiry, replacing and revoking</summary>

Every key expires. `expiresInDays` is 1 to 730, and 90 if you leave it out. A workspace can hold 25 active keys; one more answers `409`.

To replace a key: on the **API keys** page, open the key’s **More** menu and choose **Replace with a new key**. The new key keeps the type. Put it in your tool, check that it works, then revoke the old one.

Revoke a key with **Revoke** on the **API keys** page, or with this call. It stops working on the next request. Revoke it at once if it may have leaked.

```sh
curl -sS --fail-with-body -X POST \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  "https://policy.example.com/api/v1/api-keys/$KEY_ID/revoke?workspace_id=$WORKSPACE_ID"
```

</details>

<details><summary>Parameters</summary>

| Parameter | What it does |
| --- | --- |
| `enabled=true` | Only policies in effect on the date. `false` is refused. |
| `on=YYYY-MM-DD` | The date for “in effect”. Without it: today, UTC. |
| `If-None-Match` | A header. Send the last ETag to get `304` if nothing changed. |

</details>

<details><summary>Only download when something changed</summary>

Save the `ETag` header from each answer and send it with the next call. A `304` means keep your copy.

The ETag and `contentHash` also cover `asOf`. With the default date they change every UTC day, even when no policy does, so expect one full answer a day.

```sh
curl -sS -D headers.txt -o policies.json \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "https://policy.example.com/api/v1/scanner/policies"
ETAG=$(awk 'tolower($1) == "etag:" {print $2}' headers.txt | tr -d '\r')

curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  -H "If-None-Match: $ETAG" \
  "https://policy.example.com/api/v1/scanner/policies"
```

</details>

<details><summary>Dates and time</summary>

Dates are UTC calendar days, so a new day starts at midnight UTC. Pass `on=` when you need a fixed date.

</details>

<details><summary>The long address</summary>

`/api/v1/workspaces/{workspaceId}/scanner/policies` gives the same answer and the same ETag. The short address takes the workspace from your key. On the long one, another workspace's ID is refused with `403`.

</details>

<details><summary>Try it on the server's own computer</summary>

A local install answers at `http://localhost:8000`. Every other computer needs `https://`. The API also lists its own schema at `/docs` and `/openapi.json`.

</details>
