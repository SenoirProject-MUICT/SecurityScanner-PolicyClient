-- First-run setup and the global Platform owner role.
-- One row: who owns the platform (separate from workspace roles; it grants no workspace access) and
-- the SHA-256 hash of the current one-time setup code. An existing install gets the row with NO
-- owner: the migration never guesses one, and no other table is changed. Only the service role
-- (the API) can read or write it.
create table if not exists public.platform_setup (
  singleton boolean primary key default true check (singleton),
  owner_id uuid references auth.users(id) on delete set null,
  claimed_at timestamptz,
  setup_code_hash text check (setup_code_hash ~ '^[0-9a-f]{64}$'),
  setup_code_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint platform_setup_code_complete check ((setup_code_hash is null) = (setup_code_expires_at is null)),
  constraint platform_setup_no_code_once_owned check (owner_id is null or setup_code_hash is null)
);

insert into public.platform_setup (singleton) values (true) on conflict (singleton) do nothing;

alter table public.platform_setup enable row level security;
revoke all on table public.platform_setup from anon, authenticated;

-- Atomic and one-time: the row lock makes concurrent claims queue, and every claim after the
-- first sees an owner. The API checks the code in constant time first; this re-checks it so a
-- code replaced in between cannot win.
create or replace function public.claim_platform_owner(p_user_id uuid, p_code_hash text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  current_row public.platform_setup%rowtype;
begin
  select * into current_row from public.platform_setup where singleton for update;
  if not found then
    return 'invalid';
  end if;
  if current_row.owner_id is not null then
    return 'completed';
  end if;
  if current_row.setup_code_hash is null
    or current_row.setup_code_expires_at <= now()
    or current_row.setup_code_hash <> p_code_hash then
    return 'invalid';
  end if;
  update public.platform_setup
     set owner_id = p_user_id,
         claimed_at = now(),
         setup_code_hash = null,
         setup_code_expires_at = null,
         updated_at = now()
   where singleton;
  return 'claimed';
end;
$$;

revoke all on function public.claim_platform_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_platform_owner(uuid, text) to service_role;
