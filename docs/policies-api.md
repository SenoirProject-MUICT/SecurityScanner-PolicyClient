# Policies API (External Consumers)

Consumer reference for external tools reading workspace policies from the Policy Desk API.

The interactive OpenAPI specification is served by the running API at `/docs` and `/openapi.json` under the **`external`** tag. The canonical schemas are `PolicyPageResponse`, `PolicyResponse`, and `ErrorResponse`.

> **Isolation from web client routes:** This endpoint lives in its own router (`apps/backend/src/policydesk_api/api/v1/routes/external_policies.py`) and does not change any existing `/api/v1/policies` client endpoints.

## `GET /api/v1/workspaces/{workspace_id}/policies`

Returns a paginated list of policies for a workspace, ordered by most recently updated first (`updatedAt DESC, id ASC`).

`status` **defaults to `active`**, returning only **enabled and currently effective** policies (matching the web client's `getPolicyLifecycle()` rules):

- Excludes `draft`, `pending`, `rejected`, and `inactive` policies.
- Excludes **scheduled** policies (`effectiveFrom > on`).
- Excludes **expired** policies (`effectiveUntil < on`).
- Date bounds are **inclusive** on both ends (`effectiveFrom == on` and `effectiveUntil == on` are included).
- Policies with `null` `effectiveFrom` / `effectiveUntil` are unbounded on that side.

By default `on` is **UTC today**; pass `on=YYYY-MM-DD` to evaluate against another calendar date.

> **Note on `status=inactive`:** Other `status` values (`draft`, `pending`, `rejected`, `inactive`) filter by the stored `status` column only. `status=inactive` does **not** include expired policies whose stored `status` is still `"active"`.

> **Why this URL:** It uses plural nouns, lowercase kebab-case, the `/api/v1` version prefix, workspace scoping in the path (matching `/api/v1/workspaces/{workspace_id}/banner` and `/api/v1/workspaces/{workspace_id}/notification-rules`), and a query filter (`?status=active`) instead of a state-specific path segment like `/policies/enabled`.

### Authentication

Two credentials are accepted on this route, both as `Authorization: Bearer <value>`:

- **A workspace API key** (`pdk_live_…`, scope `policies:read`), made on the API keys page (see [`api-keys.md`](api-keys.md)). A key reads **only its own workspace** (`403` for another one) and only `active` and `inactive` policies (`403 {"detail": "API keys can read active and inactive policies only."}` for `draft`, `pending` and `rejected`). It must be sent over HTTPS and is limited to 120 requests per minute (`429` with `Retry-After`). Key responses carry **no person data**: `ownerId` and `createdBy` are empty strings, `submittedBy` and `createdByAvatarUrl` are `null` (the fields stay in the shape so clients keep decoding). Session callers see them as before. Other scopes are refused: a scanner key (`scanner:policies:read`) gets `403` here.
- **A signed-in user's access token** (issued by `POST /api/v1/auth/sign-in`, a Supabase Auth JWT), exactly as before; see Authorization below.

The route tells them apart by shape: a value that looks like a key goes through the key checks, anything else is treated as a user session.

To fetch **every** policy in one call (the scanner), use `GET /api/v1/workspaces/{workspace_id}/scanner/policies` with a `scanner:policies:read` key; it is documented in the OpenAPI `scanner` tag and in [`api-keys.md`](api-keys.md).

### Authorization

Requires an **active** membership in the requested workspace:

- **Owner** — allowed
- **Security admin** — allowed
- **Reviewer** — allowed
- Non-members, invited/disabled members, and owners of other workspaces — `403 Forbidden`

### Request

| Parameter | In | Type | Required | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `workspace_id` | path | `string` (min length 1) | Yes | — | UUID of the workspace to query. |
| `status` | query | `"draft" \| "pending" \| "active" \| "inactive" \| "rejected"` | No | `"active"` | Filter by workflow status. Defaults to `active` so drafts/pending/rejected are never returned unless explicitly requested. |
| `on` | query | `string` (`YYYY-MM-DD`) | No | UTC today | Calendar date used to evaluate `effectiveFrom` and `effectiveUntil` inclusively when `status=active`. |
| `limit` | query | `integer` (`1..200`) | No | `50` | Maximum number of policies to return. |
| `offset` | query | `integer` (`0..9223372036854775807`) | No | `0` | Zero-based index of the first policy to return. Offsets past the end return `200 OK` with `items: []` and the real `total`. |

### Response (`200 OK`)

Returns a `PolicyPageResponse` object. When no policies match (or `offset >= total`), `items` is `[]` and `total` reflects the total matching count.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `items` | `PolicyResponse[]` | No | Policies matching the requested filters. |
| `limit` | `integer` | No | Maximum number of policies requested for this page. |
| `offset` | `integer` | No | Zero-based index of the first returned policy. |
| `total` | `integer` | No | Total number of matching policies in the workspace. |

Each item in `items` is a `PolicyResponse`:

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `id` | `string` | No | Unique policy identifier (UUID). |
| `workspaceId` | `string` | No | Workspace that owns this policy (UUID). |
| `name` | `string` | No | Human-readable policy name. |
| `description` | `string` | No | Policy summary and rule details. |
| `labels` | `string[]` | No | Workspace label names attached to the policy. |
| `status` | `string` | No | Workflow status (`"active"` when enabled). |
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
{
  "items": [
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
  ],
  "limit": 50,
  "offset": 0,
  "total": 1
}
```

### Error codes

Standard error responses use `ErrorResponse`:

```json
{
  "detail": "You are not an active member of this workspace."
}
```

| Status | Meaning |
| --- | --- |
| `400 Bad Request` | Invalid `workspace_id` format. |
| `401 Unauthorized` | Missing, invalid, or expired Bearer access token or API key. |
| `403 Forbidden` | Caller is not an active member of `workspace_id`. |
| `422 Unprocessable Entity` | Invalid `status`, `on`, `limit`, or `offset` query parameter (FastAPI standard validation error body). |

### `curl` example

```sh
curl -sS \
  -H "Authorization: Bearer $POLICYDESK_ACCESS_TOKEN" \
  "http://127.0.0.1:8000/api/v1/workspaces/$WORKSPACE_ID/policies?status=active&limit=50&offset=0"
```
