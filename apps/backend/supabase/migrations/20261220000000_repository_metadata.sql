-- Store repository metadata already returned by GitHub's /installation/repositories endpoint
-- (description, primary language, stars, forks, visibility, and provider updated timestamp).
alter table public.repositories
  add column if not exists description text,
  add column if not exists language text,
  add column if not exists stargazers_count integer not null default 0 check (stargazers_count >= 0),
  add column if not exists forks_count integer not null default 0 check (forks_count >= 0),
  add column if not exists visibility text,
  add column if not exists provider_updated_at timestamptz;

update public.repositories
set visibility = case when is_private then 'private' else 'public' end
where visibility is null;

alter table public.repositories
  alter column visibility set default 'public',
  alter column visibility set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'repositories_visibility_check'
      and conrelid = 'public.repositories'::regclass
  ) then
    alter table public.repositories
      add constraint repositories_visibility_check
      check (visibility in ('public', 'private', 'internal'));
  end if;
end $$;
