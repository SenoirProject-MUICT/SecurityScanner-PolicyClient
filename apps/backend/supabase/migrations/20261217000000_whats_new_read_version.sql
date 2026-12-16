-- What's new: the newest release each person has read (so "New" clears per person), and the
-- person's own naming choice for pull request checks. Both live on the profile row. The
-- API's service role writes them, scoped to the caller's own id; row level security is unchanged
-- (a person can read only their own row, and still cannot write it).
alter table public.profiles
  add column if not exists whats_new_read_version text
    check (whats_new_read_version is null or whats_new_read_version ~ '^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$'),
  add column if not exists checks_label text not null default 'checks'
    check (checks_label in ('checks', 'pipeline'));

-- Rollback:
--   alter table public.profiles drop column if exists whats_new_read_version, drop column if exists checks_label;
