-- Current account display names on public.profiles, synced atomically from auth.users.
--
-- public.profiles previously stored only avatar_url and personal preferences, so policy lists
-- could not show an author's current name without reading the stale policies.created_by copy.
-- A trigger on auth.users keeps profiles.display_name in sync on every signup and rename path
-- (including users with no avatar row yet) inside the same transaction, avoiding dual-write
-- races and lost updates when avatar or preference columns are written concurrently.
--
-- Row level security and grants on public.profiles are unchanged: users can read only their
-- own row, and anon/authenticated still have no write privileges.

alter table public.profiles
  add column if not exists display_name text;

create or replace function public.profile_display_name_from_auth(
  p_raw_user_meta_data jsonb,
  p_email text
) returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    nullif(
      regexp_replace(
        coalesce(p_raw_user_meta_data ->> 'full_name', ''),
        '^[[:space:]]+|[[:space:]]+$',
        '',
        'g'
      ),
      ''
    ),
    nullif(
      regexp_replace(
        coalesce(p_raw_user_meta_data ->> 'name', ''),
        '^[[:space:]]+|[[:space:]]+$',
        '',
        'g'
      ),
      ''
    ),
    nullif(
      regexp_replace(
        split_part(coalesce(p_email, ''), '@', 1),
        '^[[:space:]]+|[[:space:]]+$',
        '',
        'g'
      ),
      ''
    )
  );
$$;

revoke all on function public.profile_display_name_from_auth(jsonb, text)
  from public, anon, authenticated;

create or replace function public.sync_profile_display_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_display_name text;
begin
  v_display_name := public.profile_display_name_from_auth(new.raw_user_meta_data, new.email);
  insert into public.profiles (id, display_name, updated_at)
  values (new.id, v_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name,
        updated_at = now()
  where public.profiles.display_name is distinct from excluded.display_name;
  return new;
end;
$$;

revoke all on function public.sync_profile_display_name()
  from public, anon, authenticated;

drop trigger if exists sync_profile_display_name on auth.users;
create trigger sync_profile_display_name
  after insert or update of raw_user_meta_data, email on auth.users
  for each row execute function public.sync_profile_display_name();

-- Idempotent backfill for existing accounts, including accounts without an avatar row.
insert into public.profiles (id, display_name, updated_at)
select
  users.id,
  public.profile_display_name_from_auth(users.raw_user_meta_data, users.email),
  now()
from auth.users users
on conflict (id) do update
  set display_name = excluded.display_name,
      updated_at = now()
where public.profiles.display_name is distinct from excluded.display_name;

-- Rollback:
--   drop trigger if exists sync_profile_display_name on auth.users;
--   drop function if exists public.sync_profile_display_name();
--   drop function if exists public.profile_display_name_from_auth(jsonb, text);
--   alter table public.profiles drop column if exists display_name;
