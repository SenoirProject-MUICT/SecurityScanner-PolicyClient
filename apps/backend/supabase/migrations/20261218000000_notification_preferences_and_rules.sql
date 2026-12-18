create table public.user_notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  app_enabled boolean not null default true,
  workspace_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.user_notification_preferences enable row level security;

create policy user_notification_preferences_select_own
  on public.user_notification_preferences for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.user_notification_preferences from public, anon, authenticated;
grant select on public.user_notification_preferences to authenticated;
grant select, insert, update on public.user_notification_preferences to service_role;

create table public.workspace_notification_rules (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event_type text not null,
  enabled boolean not null,
  roles text[] not null check (roles <@ array['owner', 'security_admin', 'reviewer']::text[]),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (workspace_id, event_type)
);

alter table public.workspace_notification_rules enable row level security;

create policy workspace_notification_rules_select_active
  on public.workspace_notification_rules for select to authenticated
  using (exists (
    select 1 from public.workspace_memberships as membership
    where membership.workspace_id = workspace_notification_rules.workspace_id
      and membership.user_id = (select auth.uid())
      and membership.status = 'active'
  ));

revoke all on public.workspace_notification_rules from public, anon, authenticated;
grant select on public.workspace_notification_rules to authenticated;
grant select, insert, update on public.workspace_notification_rules to service_role;
