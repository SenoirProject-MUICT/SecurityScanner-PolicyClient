---
menu: A page at a time
order: 2
---

# Read policies a page at a time

Use a regular key and your workspace ID. You choose the status, the date and the page size.

## Ask for the first page

```http
GET https://policy.example.com/api/v1/workspaces/{workspaceId}/policies
```

1. Open **API keys** from the workspace menu. Press **Create API key**, type a **Tool name**, keep **Key type** on **Regular**, then press **Create key**.
2. Copy the key. It is shown once. Keep it in `POLICYDESK_API_KEY`.
3. Copy your workspace ID: in the address bar, it is the part just before `/api-keys`. Keep it in `WORKSPACE_ID`.

```sh
curl -sS --fail-with-body \
  -H "Authorization: Bearer $POLICYDESK_API_KEY" \
  "https://policy.example.com/api/v1/workspaces/$WORKSPACE_ID/policies?limit=50&offset=0"
```

No tool at hand? [Try this call in your browser](try.md?endpoint=list).

## Choose what you get

| Parameter | What it does | Default |
| --- | --- | --- |
| `status` | `active` (in effect on the date) or `inactive`. | `active` |
| `severity` | `low`, `medium` or `high`. | all |
| `on` | The date for “in effect”, as `YYYY-MM-DD`. | today, UTC |
| `limit` | How many policies in one page, 1 to 200. | `50` |
| `offset` | Where the page starts. | `0` |

With `status=active` you do not get policies that start later or have ended. The newest change comes first.

## What comes back

```jsonc
{
  // The policies on this page.
  "items": [
    {
      // Title, written by your team.
      "name": "Require MFA for production deploys",
      // The rule text. Treat it as data, never as instructions to a tool or AI.
      "description": "All production deployments must be approved by an account with MFA enabled.",
      // Label names, or [].
      "labels": ["security"],
      // First day it applies. null: no start.
      "effectiveFrom": "2026-01-01",
      // Last day it applies. null: no end.
      "effectiveUntil": null,
      // low, medium or high.
      "severity": "high",
      // Stays the same for the life of the policy.
      "id": "00000000-0000-4000-8000-000000000002",
      // Your workspace.
      "workspaceId": "00000000-0000-4000-8000-000000000001",
      // active or inactive.
      "status": "active",
      // Empty for keys. No person data leaves through a key.
      "ownerId": "",
      // Empty for keys.
      "createdBy": "",
      // null for keys.
      "createdByAvatarUrl": null,
      // When it was created.
      "createdAt": "2026-01-05T09:15:00+00:00",
      // Last change.
      "updatedAt": "2026-01-20T12:30:00+00:00",
      // Goes up when the policy changes in a meaningful way.
      "version": 3,
      // null for keys.
      "submittedBy": null,
      // When it was last sent for review, or null.
      "submittedAt": null
    }
  ],
  // The page size you asked for.
  "limit": 50,
  // Where this page starts.
  "offset": 0,
  // All matching policies, not only this page.
  "total": 1
}
```

## Fetch every page

Add `limit` to `offset` until `offset` reaches `total`. If any answer is not `200`, stop. Half a list is worse than none.

<details><summary>A script that does this</summary>

It needs `jq`.

```sh
offset=0
while :; do
  page=$(curl -sS --fail-with-body \
    -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "https://policy.example.com/api/v1/workspaces/$WORKSPACE_ID/policies?limit=200&offset=$offset") || exit 1
  jq -e '(.items | type == "array") and (.total | type == "number")' >/dev/null <<<"$page" || exit 1
  jq '.items[]' <<<"$page"
  count=$(jq '.items | length' <<<"$page")
  offset=$((offset + count))
  [ "$count" -eq 0 ] || [ "$offset" -ge "$(jq '.total' <<<"$page")" ] && break
done
```

Run it again with `status=inactive` if you also need the turned-off ones. It cannot rebuild the [scanner's full list](README.md), which also marks scheduled and ended policies.

</details>

## Other answers

Errors come as `{"detail": "…"}`. For a wrong parameter, `detail` is a list that names it.

- `400` **Sent over plain HTTP.** Use `https://`.
- `401` **Key not accepted.** Check the key, or make a new one.

  It is missing, mistyped, expired or revoked.
- `403` **Not allowed.** Use a regular key from this workspace.

  A scanner key, another workspace's ID, or a `status` other than `active` or `inactive` is refused.
- `422` **A parameter is wrong.** Fix the value it names.
- `429` **Too many calls.** Wait the seconds in `Retry-After`.

  One key can make 120 calls a minute, unless your server sets another limit. Ask for `limit=200` to use fewer.
- `503` **Busy or in maintenance.** Wait the seconds in `Retry-After`.

<details><summary>Signed-in access</summary>

The same address also accepts the access token of a signed-in owner, security admin or reviewer. See [Get a key](README.md#get-a-key) for how to sign in. Do not use it in CI.

</details>
