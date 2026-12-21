-- Scanner API keys: a new scope, `scanner:policies:read`, for the fetch-all endpoint
-- GET /api/v1/workspaces/{id}/scanner/policies.
--
-- A key that holds a `scanner:*` scope holds no other scope, so a scanner key can never be widened
-- into a general read key by accident (the API refuses it, and so does this check, for anything
-- that reaches the table with the service role). The shapes that remain valid are therefore:
--   * one or more of the general scopes (today only `policies:read`), or
--   * exactly `{scanner:policies:read}`.
-- Every existing row holds `{policies:read}`, so it satisfies the new check.
alter table public.api_keys drop constraint api_keys_scopes_valid;

alter table public.api_keys
  add constraint api_keys_scopes_valid
  check (
    cardinality(scopes) >= 1
    and scopes <@ array['policies:read', 'scanner:policies:read']::text[]
    and (
      not ('scanner:policies:read' = any(scopes))
      or scopes = array['scanner:policies:read']::text[]
    )
  );
