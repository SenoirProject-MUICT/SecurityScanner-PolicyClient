-- Pull request actions. Merging, closing and reopening are done with the acting person's own GitHub
-- authorization, kept here per Policy Desk user. Tokens are encrypted by the API before they are stored,
-- and only the service role can read or write the table.
create table if not exists public.github_user_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_user_id bigint not null,
  github_login text not null,
  access_token text not null,
  access_expires_at timestamptz,
  refresh_token text,
  refresh_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- No policies: only the service role reads or writes GitHub tokens.
alter table public.github_user_links enable row level security;
revoke all on table public.github_user_links from anon, authenticated;

-- The one-word CI result shown in the review queue. Details are read live from GitHub.
alter table public.merge_requests add column if not exists checks_state text
  check (checks_state in ('success', 'failure', 'pending'));
