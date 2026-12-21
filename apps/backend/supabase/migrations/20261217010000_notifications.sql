-- In-app notifications (N1). One row per recipient. Rows are written and deleted only by the API's
-- service role (notify(), the retention job, removal cleanup); a signed-in user may read their own
-- rows and change only read_at on them.
create table public.notifications (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  category     text not null check (category in ('app', 'workspace', 'account')),
  type         text not null check (type ~ '^(app|workspace|account)\.[a-z_]+$'),
  title        text not null check (char_length(title) between 1 and 140),
  body         text check (char_length(body) <= 280),
  link         text check (link ~ '^/([^/\\]|$)'),
  actor_id     uuid references auth.users(id) on delete set null,
  data         jsonb not null default '{}'::jsonb,
  dedupe_key   text,
  created_at   timestamptz not null default now(),
  read_at      timestamptz
);

create index notifications_feed_idx on public.notifications (user_id, created_at desc, id desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;
-- Not partial, so the API can use it as an ON CONFLICT target. Null keys never collide.
create unique index notifications_dedupe_idx on public.notifications (user_id, dedupe_key);
create index notifications_retention_idx on public.notifications (created_at);
create index notifications_workspace_idx on public.notifications (workspace_id, user_id)
  where workspace_id is not null;

alter table public.notifications enable row level security;

create policy notifications_select_own on public.notifications
  for select to authenticated using (user_id = auth.uid());
create policy notifications_update_own on public.notifications
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Retention: deletes one batch of rows older than 90 days and returns how many it removed. The
-- API job calls it until it returns less than the batch size.
create function public.purge_expired_notifications(batch_size integer default 5000)
returns integer
language sql
security definer
set search_path = ''
as $$
  with doomed as (
    select id from public.notifications
    where created_at < now() - interval '90 days'
    order by created_at
    limit greatest(batch_size, 1)
    for update skip locked
  ), removed as (
    delete from public.notifications n using doomed d where n.id = d.id returning 1
  )
  select count(*)::integer from removed;
$$;

revoke all on function public.purge_expired_notifications(integer) from public, anon, authenticated;
grant execute on function public.purge_expired_notifications(integer) to service_role;
