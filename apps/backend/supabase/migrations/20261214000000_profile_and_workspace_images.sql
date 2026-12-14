-- Account avatars and workspace banners, stored as objects in Supabase Storage.
-- The API is the only writer: it validates each upload's bytes, writes with the
-- service role, and names every object with a fresh uuid. The buckets are public
-- for reading (a banner or avatar is shown to workspace members in the client),
-- but no storage policy grants a write, so client tokens cannot upload or delete.

-- One profile row per account, created the first time a person uploads an avatar.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can read their profile" on public.profiles;
create policy "Users can read their profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));

-- No insert/update/delete policies and no grants: only the API's service role,
-- which row level security does not apply to, can write profile rows.
revoke insert, update, delete, truncate on table public.profiles from anon, authenticated;

-- The workspace's banner image, shown in the workspace list and settings.
-- Nullable: a workspace without a banner renders with its default appearance.
alter table public.workspaces add column if not exists banner_url text;

-- The two public image buckets. The size and type limits repeat the API's own
-- rules (2 MB avatars, 4 MB banners, PNG/JPEG/WebP only) so even a direct
-- service-role upload cannot store anything else. The storage schema is created
-- by the storage service: on a stack that runs without it (a CI migration
-- check, a bare Postgres) the buckets cannot exist yet, so skip them instead of
-- failing the whole migration — turn storage on and run this insert there.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values
      ('avatars', 'avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp']),
      ('workspace-banners', 'workspace-banners', true, 4194304, array['image/png', 'image/jpeg', 'image/webp'])
    on conflict (id) do update set
      public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
  else
    raise notice 'storage schema not present: skipping image bucket creation; run this insert once storage runs';
  end if;
end
$$;

-- Rollback, if the feature ever needs to be removed from a database:
--   delete from storage.objects where bucket_id in ('avatars', 'workspace-banners');
--   delete from storage.buckets where id in ('avatars', 'workspace-banners');
--   alter table public.workspaces drop column if exists banner_url;
--   drop table if exists public.profiles;
