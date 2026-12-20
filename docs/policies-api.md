# Policies API

Consumer reference for reading enabled policies from the Policy Desk API.

The interactive OpenAPI specification is served by the running API at `/docs` and `/openapi.json`. The canonical response schema is `PolicyResponse`.

## `GET /api/v1/policies/enabled`

Returns every **enabled** (`status == "active"`) policy in the specified workspace, ordered by most recently updated first (`updatedAt DESC, id ASC`).

Policies in `draft`, `pending`, `rejected`, or `inactive` status are excluded. Like `GET /api/v1/policies`, this endpoint returns all matching policies without pagination (internally fetching all PostgREST pages).

> **Date windows:** Only the stored `status` column is filtered server-side. If your consumer also enforces effective date windows (`effectiveFrom` / `effectiveUntil`), evaluate them in your own time zone.

### Authentication

Uses the existing session authentication (`Authorization: Bearer <access_token>`), issued by `POST /api/v1/auth/sign-in` (Supabase Auth JWT). No separate API key or webhook token is used.

### Authorization

Requires an **active** membership in the requested workspace:

- **Owner** — allowed
- **Security admin** — allowed
- **Reviewer** — allowed
- Non-members, invited/disabled members, and owners of other workspaces — `403 Forbidden`

### Request

| Parameter | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `workspace_id` | query | `string` (min length 1) | Yes | UUID of the workspace to query. |

### Response (`200 OK`)

Returns a JSON array of `PolicyResponse` objects. Returns `[]` when the workspace has no enabled policies.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `id` | `string` | No | Unique policy identifier (UUID). |
| `workspaceId` | `string` | No | Workspace that owns this policy (UUID). |
| `name` | `string` | No | Human-readable policy name. |
| `description` | `string` | No | Policy summary and rule details. |
| `labels` | `string[]` | No | Workspace label names attached to the policy. |
| `status` | `string` | No | Workflow status. Always `"active"` on this endpoint. |
| `effectiveFrom` | `string` | Yes | Optional ISO date (`YYYY-MM-DD`) when the policy starts applying. |
| `effectiveUntil` | `string` | Yes | Optional ISO date (`YYYY-MM-DD`) when the policy stops applying. |
| `ownerId` | `string` | No | User ID of the policy creator (UUID), or `""` if unavailable. |
| `createdBy` | `string` | No | Display name of the member who created the policy. |
| `createdByAvatarUrl` | `string` | Yes | Public avatar URL of the creator when uploaded. |
| `createdAt` | `string` | No | ISO 8601 timestamp when the policy was created. |
| `updatedAt` | `string` | No | ISO 8601 timestamp when the policy was last updated. |
| `version` | `integer` | No | Content version incremented on every material edit (`>= 1`). |
| `submittedBy` | `string` | Yes | User ID of the member who last submitted the policy for review. |
| `submittedAt` | `string` | Yes | ISO 8601 timestamp of the last review submission. |

#### Example response

```json
[
  {
    "id": "9f6b4b2a-8c3d-4c8a-9b7d-2f1e5a6c7d8e",
    "workspaceId": "00000000-0000-0000-0000-000000000001",
    "name": "Require MFA for production deploys",
    "description": "All production deployments must be approved by an account with MFA enabled.",
    "labels": ["security", "compliance"],
    "status": "active",
    "effectiveFrom": "2026-01-01",
    "effectiveUntil": null,
    "ownerId": "3a1f2b4c-5d6e-7f80-9a1b-2c3d4e5f6a7b",
    "createdBy": "Ada Lovelace",
    "createdByAvatarUrl": null,
    "createdAt": "2026-01-01T00:00:00+00:00",
    "updatedAt": "2026-01-02T12:30:00+00:00",
    "version": 1,
    "submittedBy": null,
    "submittedAt": null
  }
]
```

### Error codes

| Status | Meaning |
| --- | --- |
| `401 Unauthorized` | Missing, invalid, or expired Bearer access token. |
| `403 Forbidden` | Caller is not an active member of `workspace_id`. |
| `422 Unprocessable Entity` | `workspace_id` query parameter is missing or empty. |

### `curl` example

```sh
curl -sS \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  "http://127.0.0.1:8000/api/v1/policies/enabled?workspace_id=$WORKSPACE_ID"
```
