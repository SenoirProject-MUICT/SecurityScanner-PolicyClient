-- Per-user interface language preference on public.profiles.
-- The API's service role writes it, scoped to the caller's own id; row level security and grants
-- on public.profiles are unchanged (a person can read only their own row, and still cannot write it).
alter table public.profiles
  add column if not exists language text not null default 'en'
    check (language in ('en', 'th'));

-- Rollback:
--   alter table public.profiles drop column if exists language;
