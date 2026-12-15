-- In-app GitHub App connection (App-manifest flow).
-- 1) The one GitHub App this server uses. Secrets are Fernet-encrypted by the API; no one but the service role can read this table.
-- 2) One-time setup states, so a manifest callback link can be used once.
create table if not exists public.github_app_credentials (
  singleton boolean primary key default true check (singleton),
  app_id bigint not null,
  slug text not null,
  name text not null,
  html_url text,
  client_id text not null,
  target_type text not null check (target_type in ('personal', 'organization')),
  target_login text,
  workspace_id uuid references public.workspaces(id) on delete set null,
  connected_by uuid references auth.users(id) on delete set null,
  encrypted_client_secret text not null,
  encrypted_private_key text not null,
  encrypted_webhook_secret text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.github_app_setup_states (
  nonce text primary key,
  user_id uuid not null,
  workspace_id uuid not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists github_app_setup_states_expires_idx on public.github_app_setup_states (expires_at);

-- No policies: only the service role reads or writes these tables.
alter table public.github_app_credentials enable row level security;
alter table public.github_app_setup_states enable row level security;
revoke all on table public.github_app_credentials from anon, authenticated;
revoke all on table public.github_app_setup_states from anon, authenticated;
