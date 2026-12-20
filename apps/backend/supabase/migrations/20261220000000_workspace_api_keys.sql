-- Workspace API keys for external tools (read-only API). A key is "pdk_live_" plus 32 random
-- bytes; only its SHA-256 is stored, so the secret cannot be read back and is shown once, when the
-- key is created. The table is reached only through the API's service role: row level security is
-- on, there are no policies, and anon/authenticated have no privileges, so no signed-in user or
-- anon-key holder can read key_hash or any other column through PostgREST.
create table public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name         text not null check (char_length(btrim(name)) between 1 and 80),
  -- What lists show to tell keys apart: "pdk_live_" and the first 4 characters of the secret.
  prefix       text not null check (prefix ~ '^pdk_live_[A-Za-z0-9_-]{4}$'),
  key_hash     text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes       text[] not null default array['policies:read'],
  created_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  constraint api_keys_key_hash_unique unique (key_hash),
  constraint api_keys_scopes_valid
    check (cardinality(scopes) >= 1 and scopes <@ array['policies:read']::text[])
);

create index api_keys_workspace_idx on public.api_keys (workspace_id, created_at desc, id);

alter table public.api_keys enable row level security;

revoke all on public.api_keys from anon, authenticated;

-- At most 25 active (not revoked, not expired) keys per workspace. Enforced here, not in the API,
-- so two simultaneous creates cannot both take the last slot: inserts for one workspace queue on
-- an advisory lock until the earlier one commits, and each then counts the committed rows. The
-- custom SQLSTATE PT409 makes PostgREST answer 409; the API turns it into its own message.
-- Keep the 25 in step with MAX_ACTIVE_KEYS in services/api_keys.py.
create function public.enforce_api_key_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || new.workspace_id::text, 0));
  if (
    select count(*)
    from public.api_keys k
    where k.workspace_id = new.workspace_id
      and k.revoked_at is null
      and (k.expires_at is null or k.expires_at > now())
  ) >= 25 then
    raise exception 'A workspace can hold 25 active API keys.' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_api_key_limit() from public, anon, authenticated;

create trigger api_keys_limit
  before insert on public.api_keys
  for each row execute function public.enforce_api_key_limit();
