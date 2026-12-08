-- The first import runs after the browser is already back from GitHub, so its
-- outcome has to be stored: it tells the Repositories page "still importing",
-- "done", or why it failed.
alter table public.repository_connections add column if not exists sync_error text;
alter table public.repository_connections add column if not exists last_synced_at timestamptz;
